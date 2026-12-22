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

		// Stamped per grant, so a crash mid-loop resends at most one.
		await db
			.update(accessGrant)
			.set({ expiryReminderSentAt: new Date() })
			.where(eq(accessGrant.id, row.grantId));
	}

	return { queued: due.length };
}

/** Has a stamp of its own: `expiry_reminder_sent_at` would suppress the later expiry warning. */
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
				isNull(accessGrant.expiresAt),
				isNull(accessGrant.revokedAt),
				isNull(accessGrant.closedAt),
				isNull(accessGrant.acceptanceReminderSentAt),
				gt(accessGrant.acceptanceDueAt, sql`now()`),
				lte(
					accessGrant.acceptanceDueAt,
					sql`now() + make_interval(days => ${options.reminderDays})`
				),
				isNull(requester.purgedAt)
			)
		);

	for (const row of due) {
		await enqueueEmail(db, {
			to: row.email,
			template: 'acceptance_expiring',
			locale: row.locale,
			payload: {
				dueAt: row.acceptanceDueAt!.toISOString().slice(0, 10)
			}
		});

		await db
			.update(accessGrant)
			.set({ acceptanceReminderSentAt: new Date() })
			.where(eq(accessGrant.id, row.grantId));
	}

	return { queued: due.length };
}

export async function closeUnacceptedGrants(db: Db): Promise<{ closed: number }> {
	const closed = await db
		.update(accessGrant)
		.set({ closedAt: new Date() })
		.where(
			and(
				isNull(accessGrant.expiresAt),
				isNull(accessGrant.revokedAt),
				isNull(accessGrant.closedAt),
				lte(accessGrant.acceptanceDueAt, sql`now()`)
			)
		)
		.returning({ id: accessGrant.id });

	return { closed: closed.length };
}
