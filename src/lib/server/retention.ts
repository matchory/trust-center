import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { eventDelivery, outboundEmail, rateLimit } from './db/schema';
import type { Db } from './db';

export async function sweepRateLimits(
	db: Db,
	options: { olderThanHours: number }
): Promise<{ deleted: number }> {
	const deleted = await db
		.delete(rateLimit)
		.where(
			lt(rateLimit.windowStart, sql`now() - make_interval(hours => ${options.olderThanHours})`)
		)
		.returning({ key: rateLimit.key });

	return { deleted: deleted.length };
}

// A `verify_request` payload carries the magic link. Pending rows would fail the drain once
// blanked.
export async function redactDeliveredMail(
	db: Db,
	options: { retentionDays: number }
): Promise<{ redacted: number }> {
	const redacted = await db
		.update(outboundEmail)
		.set({ to: '', payload: {} })
		.where(
			and(
				inArray(outboundEmail.status, ['sent', 'failed']),
				lt(outboundEmail.createdAt, sql`now() - make_interval(days => ${options.retentionDays})`),
				sql`${outboundEmail.to} <> ''`
			)
		)
		.returning({ id: outboundEmail.id });

	return { redacted: redacted.length };
}

export async function sweepEventDeliveries(
	db: Db,
	options: { retentionDays: number }
): Promise<{ deleted: number }> {
	const deleted = await db
		.delete(eventDelivery)
		.where(
			and(
				inArray(eventDelivery.status, ['delivered', 'failed', 'skipped']),
				lt(eventDelivery.createdAt, sql`now() - make_interval(days => ${options.retentionDays})`)
			)
		)
		.returning({ id: eventDelivery.id });

	return { deleted: deleted.length };
}

export async function expireUnsentQuestions(db: Db): Promise<{ withdrawn: number }> {
	const withdrawn = await db
		.update(outboundEmail)
		.set({ status: 'failed', payload: {} })
		.where(
			and(
				eq(outboundEmail.template, 'request_question'),
				eq(outboundEmail.status, 'pending'),
				lt(outboundEmail.createdAt, sql`now() - make_interval(days => 7)`)
			)
		)
		.returning({ id: outboundEmail.id });

	return { withdrawn: withdrawn.length };
}
