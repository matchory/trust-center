import { and, asc, eq, gt, inArray, isNull, lte, sql, type SQL } from 'drizzle-orm';
import { countGrantDocuments } from './grants';
import { accessGrant, requester } from '../db/schema';
import { enqueueEmail } from '../mail/queue';
import { grantAgreements } from '../nda/acceptance';
import { waitingVerdict, type WaitingVerdict } from '../nda/waiting';
import { issueMagicLink } from '../identity/magic-link';
import { unlessPurged } from '../identity/requester';
import { localizePath } from '../../i18n/locale';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { Db } from '../db';

export interface ExpiringGrant {
	grantId: string;
	requesterId: string;
	expiresAt: Date;
	email: string;
	name: string;
	locale: string;
}

/**
 * Live grants whose access ends within `days`.
 *
 * The predicate, separated from the mail. Spec §8.1: the Overview's tile and
 * this file's reminder job must not hold two ideas of what "expiring" means,
 * and the difference between them is exactly one filter — the job skips a
 * grant it has already written to, the tile must not, because a warned grant
 * is still an expiring one. Calling the job to find out would both send mail
 * and under-report by precisely the grants somebody has already been warned
 * about.
 *
 * A purged requester is excluded from both. Their email column no longer names
 * them, so the job must not mail it and the tile must not print it.
 */
export async function expiringSoon(
	db: Db,
	options: { days: number; unremindedOnly?: boolean }
): Promise<ExpiringGrant[]> {
	const rows = await db
		.select({
			grantId: accessGrant.id,
			requesterId: accessGrant.requesterId,
			expiresAt: accessGrant.expiresAt,
			email: requester.email,
			name: requester.name,
			locale: requester.locale
		})
		.from(accessGrant)
		.innerJoin(requester, eq(accessGrant.requesterId, requester.id))
		.where(
			and(
				isNull(accessGrant.revokedAt),
				// Still live — a warning after the fact is noise...
				gt(accessGrant.expiresAt, sql`now()`),
				// ...but inside the window.
				lte(accessGrant.expiresAt, sql`now() + make_interval(days => ${options.days})`),
				isNull(requester.purgedAt),
				...(options.unremindedOnly ? [isNull(accessGrant.expiryReminderSentAt)] : [])
			)
		)
		.orderBy(asc(accessGrant.expiresAt));

	// The `gt(expiresAt, now())` filter above guarantees every row has one.
	return rows.map((row) => ({ ...row, expiresAt: row.expiresAt! }));
}

/**
 * Access ends by itself — `grantedDocuments` filters on `expiresAt`, so there
 * is no "expire the grant" job and no window in which a lapsed grant still
 * works. This job only sends the notice that precedes it.
 *
 * `reminderDays` and `locales` are arguments rather than `getConfig()` calls,
 * as in `drainOutbox` and `sweepUnverifiedRequests`: the job that calls this
 * owns the lookup, and a function that needs a fully configured environment to
 * answer a question about rows is untestable.
 */
export async function sendExpiryReminders(
	db: Db,
	options: { reminderDays: number; locales: readonly string[] }
): Promise<{ queued: number }> {
	// The same predicate the Overview's tile reads, plus the one filter that is
	// this job's alone: a grant already written to must not be written to twice.
	const due = await expiringSoon(db, { days: options.reminderDays, unremindedOnly: true });

	let queued = 0;
	for (const row of due) {
		const sent = await unlessPurged(db, row.requesterId, async (tx) => {
			await enqueueEmail(tx, {
				to: row.email,
				template: 'grant_expiring',
				locale: row.locale,
				payload: {
					expiresAt: row.expiresAt.toISOString().slice(0, 10),
					documentCount: await countGrantDocuments(tx, row.grantId, { locales: options.locales })
				}
			});

			// Stamped with the mail, in one transaction: a crash mid-loop leaves
			// nobody reminded twice or stamped without a mail.
			await tx
				.update(accessGrant)
				.set({ expiryReminderSentAt: new Date() })
				.where(eq(accessGrant.id, row.grantId));
			return true;
		});
		if (sent) queued++;
	}

	return { queued };
}

/** Approved, waiting on an acceptance, and not ended by anybody. */
function grantIsWaiting(): SQL {
	return and(
		isNull(accessGrant.expiresAt),
		isNull(accessGrant.revokedAt),
		isNull(accessGrant.closedAt)
	)!;
}

/**
 * `waitingVerdict` for these grants, today's reading of what each owes. The
 * reminder, the closing sweep and the postponement each act on one verdict, so
 * no grant can be told to sign, closed and kept at once.
 */
async function verdicts(
	db: Db,
	grants: readonly { id: string; acceptanceDueAt: Date | null }[],
	options: { locales: readonly string[] }
): Promise<Map<string, WaitingVerdict>> {
	if (grants.length === 0) return new Map();

	const now = new Date();
	const agreements = await grantAgreements(
		db,
		inArray(
			accessGrant.id,
			grants.map((grant) => grant.id)
		),
		options
	);
	return new Map(
		grants.map((grant) => [
			grant.id,
			waitingVerdict(
				{
					// `access_grant_inert_check` guarantees one on a waiting grant.
					acceptanceDueAt: grant.acceptanceDueAt!,
					deliverable: agreements.get(grant.id)?.deliverable ?? 0,
					owed: agreements.get(grant.id)?.owed ?? []
				},
				now
			)
		])
	);
}

/**
 * Updates these grants, locked in id order first. `activateGrants` takes them in
 * the same order, so a page load and the job never wait on each other in a
 * circle. The predicate is applied to the locked rows: one that started or
 * ended since it was read is left alone.
 */
async function updateWaiting(
	db: Db,
	grantIds: readonly string[],
	set: PgUpdateSetSource<typeof accessGrant>
): Promise<number> {
	if (grantIds.length === 0) return 0;

	return db.transaction(async (tx) => {
		const locked = await tx
			.select({ id: accessGrant.id })
			.from(accessGrant)
			.where(and(grantIsWaiting(), inArray(accessGrant.id, [...grantIds])))
			.orderBy(asc(accessGrant.id))
			.for('update');
		if (locked.length === 0) return 0;

		await tx
			.update(accessGrant)
			.set(set)
			.where(
				inArray(
					accessGrant.id,
					locked.map((row) => row.id)
				)
			);
		return locked.length;
	});
}

/**
 * Moves the acceptance deadline of a grant its holder can do nothing about, once
 * it comes within the reminder window (or has just passed).
 *
 * The deadline exists to end an approval nobody took up. Nobody can take up an
 * agreement that is not asked for or cannot be read, so letting it run out
 * would end somebody's access for not doing something they were never asked to.
 * Closing at the deadline is therefore wrong, and leaving a passed deadline in
 * place is no better: activation refuses such a grant, so documents published
 * again a day later would find the approval dead. So the grant stays approved,
 * its term unstarted. Staff end it by revoking it, and a purged requester's is
 * left to its deadline, which closes it: there is nobody to keep it for.
 *
 * Only that verdict (`waitingVerdict`): a grant that may start is started, and
 * one whose holder let the deadline pass is ended by `closeUnacceptedGrants`.
 *
 * The new deadline is the acceptance window after the reminder window, not from
 * now. So the grant leaves this query until the acceptance window is over,
 * whatever the two settings are, and an agreement asked for again just before
 * the next move still leaves its holder the reminder window, less at most one
 * run of the job. The reminder's stamp goes with the old deadline, or the new
 * one would pass unannounced.
 */
export async function postponeUnaskedDeadlines(
	db: Db,
	options: { reminderDays: number; dueDays: number; locales: readonly string[] }
): Promise<{ postponed: number }> {
	const due = await db
		.select({
			id: accessGrant.id,
			acceptanceDueAt: accessGrant.acceptanceDueAt
		})
		.from(accessGrant)
		.innerJoin(requester, eq(requester.id, accessGrant.requesterId))
		.where(
			and(
				grantIsWaiting(),
				isNull(requester.purgedAt),
				lte(
					accessGrant.acceptanceDueAt,
					sql`now() + make_interval(days => ${options.reminderDays})`
				)
			)
		);
	const verdict = await verdicts(db, due, options);
	const unasked = due.filter((row) => verdict.get(row.id) === 'postpone');

	return {
		postponed: await updateWaiting(
			db,
			unasked.map((row) => row.id),
			{
				acceptanceDueAt: sql`now() + make_interval(days => ${options.reminderDays + options.dueDays})`,
				acceptanceReminderSentAt: null
			}
		)
	};
}

/**
 * §7.4's nudge: one reminder before an inert grant's acceptance deadline, to a
 * requester who was approved and has not signed yet.
 *
 * It runs alongside `sendExpiryReminders` rather than widening it, because that
 * one filters `expires_at > now()` and an inert grant has no expiry at all —
 * the two queries want disjoint rows.
 *
 * The stamp is `acceptance_reminder_sent_at`, a column of its own. Reusing
 * `expiry_reminder_sent_at` would spend it here, while the grant is still
 * inert; `sendExpiryReminders` filters on that column being null, so access
 * would later end with no warning — for every grant that went through an
 * agreement, with nothing failing and nothing logged.
 *
 * Only to a holder who has an agreement to accept (`waitingVerdict`'s `wait`):
 * the mail says one still needs their consent.
 */
export async function sendAcceptanceReminders(
	db: Db,
	options: { reminderDays: number; locales: readonly string[] }
): Promise<{ queued: number }> {
	const candidates = await db
		.select({
			grantId: accessGrant.id,
			requesterId: accessGrant.requesterId,
			acceptanceDueAt: accessGrant.acceptanceDueAt,
			email: requester.email,
			locale: requester.locale
		})
		.from(accessGrant)
		.innerJoin(requester, eq(accessGrant.requesterId, requester.id))
		.where(
			and(
				grantIsWaiting(),
				isNull(accessGrant.acceptanceReminderSentAt),
				// Still open — a nudge after the deadline is noise...
				gt(accessGrant.acceptanceDueAt, sql`now()`),
				// ...but inside the window.
				lte(
					accessGrant.acceptanceDueAt,
					sql`now() + make_interval(days => ${options.reminderDays})`
				),
				// A purged requester's email column no longer names them, and
				// mailing whatever is left there is the one thing erasure must not do.
				isNull(requester.purgedAt)
			)
		);

	const verdict = await verdicts(
		db,
		candidates.map((row) => ({ id: row.grantId, acceptanceDueAt: row.acceptanceDueAt })),
		options
	);
	const due = candidates.filter((row) => verdict.get(row.grantId) === 'wait');

	let queued = 0;
	for (const row of due) {
		const sent = await unlessPurged(db, row.requesterId, async (tx) => {
			await enqueueEmail(tx, {
				to: row.email,
				template: 'acceptance_expiring',
				locale: row.locale,
				payload: {
					// The `gt(acceptanceDueAt, now())` filter guarantees this row has one.
					dueAt: row.acceptanceDueAt!.toISOString().slice(0, 10)
				}
			});

			// Stamped with the mail, in one transaction: a crash mid-loop leaves
			// nobody reminded twice or stamped without a mail.
			await tx
				.update(accessGrant)
				.set({ acceptanceReminderSentAt: new Date() })
				.where(eq(accessGrant.id, row.grantId));
			return true;
		});
		if (sent) queued++;
	}

	return { queued };
}

/**
 * Gives the terminal transition a row of its own: an approval whose acceptance
 * deadline passed is closed.
 *
 * Correctness never depended on this sweep — `isActivatable` already refuses a
 * grant whose deadline has passed, and `grantConfersDocument` already refuses
 * one with no expiry. What the column buys is a fact Phase 5 can count:
 * "approved and never accepted" is a funnel signal, and reconstructing it later
 * from the absence of other rows is not the same thing.
 *
 * Only a grant whose holder let the deadline pass (`waitingVerdict`'s `close`):
 * "approved and never accepted" is untrue of one that nobody could accept. What
 * happens to those is `postponeUnaskedDeadlines`.
 *
 * An erased requester's grant is closed whatever the verdict. Starting and
 * postponing both leave erased people out, so any other verdict on theirs would
 * never be acted on, and the console would show it as about to start for good.
 */
export async function closeUnacceptedGrants(
	db: Db,
	options: { locales: readonly string[] }
): Promise<{ closed: number }> {
	// Not re-closed (`grantIsWaiting`): the first sweep is when the approval
	// actually ended.
	const passed = await db
		.select({
			id: accessGrant.id,
			acceptanceDueAt: accessGrant.acceptanceDueAt,
			purgedAt: requester.purgedAt
		})
		.from(accessGrant)
		.innerJoin(requester, eq(requester.id, accessGrant.requesterId))
		.where(and(grantIsWaiting(), lte(accessGrant.acceptanceDueAt, sql`now()`)));
	const verdict = await verdicts(db, passed, options);

	return {
		closed: await updateWaiting(
			db,
			passed.flatMap((row) => (row.purgedAt || verdict.get(row.id) === 'close' ? [row.id] : [])),
			{ closedAt: new Date() }
		)
	};
}

/**
 * Tells a holder their access began, when the job began it. Nobody else would:
 * they signed nothing and opened nothing, and the last mail they had may say the
 * documents stay closed.
 *
 * A grant that answered a request gets the approval mail, which says exactly
 * this: approved, how many documents, until when, a link. One that came from an
 * invitation answered no request, and the invitation would speak of an
 * agreement still to come, so it has a mail of its own.
 */
export async function announceStartedGrant(
	db: Db,
	grantId: string,
	options: { baseUrl: string; linkTtlMinutes: number; locales: readonly string[] }
): Promise<void> {
	const [grant] = await db
		.select({
			requesterId: accessGrant.requesterId,
			requestId: accessGrant.requestId,
			expiresAt: accessGrant.expiresAt,
			email: requester.email,
			locale: requester.locale
		})
		.from(accessGrant)
		.innerJoin(requester, eq(requester.id, accessGrant.requesterId))
		.where(eq(accessGrant.id, grantId))
		.limit(1);
	if (!grant?.expiresAt) return;

	const { token } = await issueMagicLink(db, {
		purpose: 'sign_in',
		requesterId: grant.requesterId,
		ttlMinutes: options.linkTtlMinutes
	});
	await enqueueEmail(db, {
		to: grant.email,
		template: grant.requestId ? 'request_approved' : 'access_started',
		locale: grant.locale,
		payload: {
			url: `${options.baseUrl}${localizePath(
				`/access/verify?token=${encodeURIComponent(token)}`,
				grant.locale
			)}`,
			documentCount: await countGrantDocuments(db, grantId, { locales: options.locales }),
			expiresAt: grant.expiresAt.toISOString().slice(0, 10),
			linkTtlMinutes: options.linkTtlMinutes
		}
	});
}
