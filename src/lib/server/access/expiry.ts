import { and, asc, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import { countGrantDocuments } from './grants';
import { accessGrant, requester } from '../db/schema';
import { enqueueEmail } from '../mail/queue';
import type { Db } from '../db';

export interface ExpiringGrant {
	grantId: string;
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

	for (const row of due) {
		await enqueueEmail(db, {
			to: row.email,
			template: 'grant_expiring',
			locale: row.locale,
			payload: {
				expiresAt: row.expiresAt.toISOString().slice(0, 10),
				documentCount: await countGrantDocuments(db, row.grantId, { locales: options.locales })
			}
		});

		// Stamped per grant, immediately after queueing, so a crash mid-loop
		// resends at most one reminder rather than all of them.
		await db
			.update(accessGrant)
			.set({ expiryReminderSentAt: new Date() })
			.where(eq(accessGrant.id, row.grantId));
	}

	return { queued: due.length };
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
 */
export async function sendAcceptanceReminders(
	db: Db,
	options: { reminderDays: number }
): Promise<{ queued: number }> {
	const due = await db
		.select({
			grantId: accessGrant.id,
			acceptanceDueAt: accessGrant.acceptanceDueAt,
			email: requester.email,
			locale: requester.locale
		})
		.from(accessGrant)
		.innerJoin(requester, eq(accessGrant.requesterId, requester.id))
		.where(
			and(
				// Inert: waiting on an acceptance, no clock started.
				isNull(accessGrant.expiresAt),
				isNull(accessGrant.revokedAt),
				isNull(accessGrant.closedAt),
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

	for (const row of due) {
		await enqueueEmail(db, {
			to: row.email,
			template: 'acceptance_expiring',
			locale: row.locale,
			payload: {
				// The `gt(acceptanceDueAt, now())` filter guarantees this row has one.
				dueAt: row.acceptanceDueAt!.toISOString().slice(0, 10)
			}
		});

		// Stamped per grant, immediately after queueing, so a crash mid-loop
		// resends at most one nudge rather than all of them.
		await db
			.update(accessGrant)
			.set({ acceptanceReminderSentAt: new Date() })
			.where(eq(accessGrant.id, row.grantId));
	}

	return { queued: due.length };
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
 */
export async function closeUnacceptedGrants(db: Db): Promise<{ closed: number }> {
	const closed = await db
		.update(accessGrant)
		.set({ closedAt: new Date() })
		.where(
			and(
				isNull(accessGrant.expiresAt),
				isNull(accessGrant.revokedAt),
				// Not re-closed: the first sweep is when the approval actually ended.
				isNull(accessGrant.closedAt),
				lte(accessGrant.acceptanceDueAt, sql`now()`)
			)
		)
		.returning({ id: accessGrant.id });

	return { closed: closed.length };
}
