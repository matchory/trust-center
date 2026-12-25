import { and, asc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { countGrantDocuments, grantIsWaiting } from './grants';
import { countGrantAnswers } from './your-answers';
import { accessGrant, requester } from '../db/schema';
import { enqueueEmail } from '../mail/queue';
import { grantAgreements } from '../nda/acceptance';
import { waitingVerdict, type WaitingVerdict } from '../nda/waiting';
import { issueMagicLink, magicLinkUrl } from '../identity/magic-link';
import { unlessPurged } from '../identity/requester';
import { recordEvents } from '../audit';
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
				gt(accessGrant.expiresAt, sql`now()`),
				lte(accessGrant.expiresAt, sql`now() + make_interval(days => ${options.days})`),
				isNull(requester.purgedAt),
				...(options.unremindedOnly ? [isNull(accessGrant.expiryReminderSentAt)] : [])
			)
		)
		.orderBy(asc(accessGrant.expiresAt));

	return rows.map((row) => ({ ...row, expiresAt: row.expiresAt! }));
}

export async function sendExpiryReminders(
	db: Db,
	options: { reminderDays: number; locales: readonly string[] }
): Promise<{ queued: number }> {
	const due = await expiringSoon(db, { days: options.reminderDays, unremindedOnly: true });

	let queued = 0;
	for (const row of due) {
		const sent = await unlessPurged(db, row.requesterId, async (tx) => {
			const documentCount = await countGrantDocuments(tx, row.grantId, {
				locales: options.locales
			});
			// Not stamped: a document published before the expiry is still worth a reminder.
			if (documentCount === 0) return false;

			await enqueueEmail(tx, {
				to: row.email,
				template: 'grant_expiring',
				locale: row.locale,
				payload: {
					expiresAt: row.expiresAt.toISOString().slice(0, 10),
					documentCount
				}
			});

			// In the mail's transaction: a crash mid-loop reminds nobody twice.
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

/** Locks in id order, as `activateGrants` updates, so a page load and the job cannot deadlock. */
async function updateWaiting(
	db: Db,
	grantIds: readonly string[],
	set: PgUpdateSetSource<typeof accessGrant>
): Promise<string[]> {
	if (grantIds.length === 0) return [];

	return db.transaction(async (tx) => {
		const locked = await tx
			.select({ id: accessGrant.id })
			.from(accessGrant)
			.where(and(grantIsWaiting(), inArray(accessGrant.id, [...grantIds])))
			.orderBy(asc(accessGrant.id))
			.for('update');
		const ids = locked.map((row) => row.id);
		if (ids.length > 0) await tx.update(accessGrant).set(set).where(inArray(accessGrant.id, ids));
		return ids;
	});
}

/**
 * The new deadline lies past the reminder window, so the next run does not move it again, and
 * the reminder's stamp is cleared, or the new deadline would pass unannounced.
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

	const postponed = await updateWaiting(
		db,
		unasked.map((row) => row.id),
		{
			acceptanceDueAt: sql`now() + make_interval(days => ${options.reminderDays + options.dueDays})`,
			acceptanceReminderSentAt: null
		}
	);
	return { postponed: postponed.length };
}

/** Has a stamp of its own: `expiry_reminder_sent_at` would suppress the later expiry warning. */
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
				gt(accessGrant.acceptanceDueAt, sql`now()`),
				lte(
					accessGrant.acceptanceDueAt,
					sql`now() + make_interval(days => ${options.reminderDays})`
				),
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
					dueAt: row.acceptanceDueAt!.toISOString().slice(0, 10)
				}
			});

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

/** An erased requester's is closed whatever the verdict: nothing else would ever end it. */
export async function closeUnacceptedGrants(
	db: Db,
	options: { locales: readonly string[] }
): Promise<{ closed: number }> {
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

	const reasons = new Map<string, 'requester_erased' | 'agreement_not_accepted'>();
	for (const row of passed) {
		if (row.purgedAt) reasons.set(row.id, 'requester_erased');
		else if (verdict.get(row.id) === 'close') reasons.set(row.id, 'agreement_not_accepted');
	}

	return db.transaction(async (tx) => {
		const closed = await updateWaiting(tx, [...reasons.keys()], { closedAt: new Date() });
		await recordEvents(
			tx,
			closed.map((grantId) => ({
				action: 'access_grant.closed',
				actor: { type: 'system', id: null },
				subjectType: 'access_grant',
				subjectId: grantId,
				meta: { reason: reasons.get(grantId) }
			}))
		);
		return { closed: closed.length };
	});
}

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
			url: magicLinkUrl(options.baseUrl, grant.locale, { token, purpose: 'sign_in' }),
			documentCount: await countGrantDocuments(db, grantId, { locales: options.locales }),
			answerCount: await countGrantAnswers(db, grantId),
			expiresAt: grant.expiresAt.toISOString().slice(0, 10),
			linkTtlMinutes: options.linkTtlMinutes
		}
	});
}
