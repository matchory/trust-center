import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { eventDelivery, outboundEmail, rateLimit } from './db/schema';
import type { Db } from './db';

/**
 * Drops rate-limit counters whose window is long past.
 *
 * The table grows a row per key forever otherwise. Nothing reads a counter
 * older than its window — `consumeRateLimit`'s upsert restarts one it finds
 * aged out — so deleting them changes no decision. Note the direction of the
 * risk: deleting a counter can only ever forgive, never deny, which is why the
 * cutoff is hours rather than minutes.
 */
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

/**
 * Deletes settled notifications past the retention window.
 *
 * `outbound_email` otherwise names every address this deployment has ever
 * mailed, forever — a retention policy nobody chose — and its payloads carry
 * magic-link URLs, and a spent token is still a token. Nothing reads a settled
 * row: the drain claims pending ones, and the purge and the request sweep blank
 * the ones they must at once. So the row goes, rather than being kept blanked
 * and read by every later sweep.
 *
 * Only settled rows. A pending notification has not been delivered, however
 * old; withdrawing one is `expireUnsentQuestions`' decision, not this one's.
 */
export async function sweepSettledMail(
	db: Db,
	options: { retentionDays: number }
): Promise<{ deleted: number }> {
	const deleted = await db
		.delete(outboundEmail)
		.where(
			and(
				inArray(outboundEmail.status, ['sent', 'failed']),
				lt(outboundEmail.createdAt, sql`now() - make_interval(days => ${options.retentionDays})`)
			)
		)
		.returning({ id: outboundEmail.id });

	return { deleted: deleted.length };
}

/**
 * Drops terminal `event_delivery` rows past the retention window.
 *
 * Terminal deliveries are a log of what went where, and thirty days is long
 * enough to answer "did that approval reach n8n?". Pending rows are never
 * swept, however old: one is still owed a delivery.
 *
 * Nothing here is personal data — `audit_seq` and `audit_id` are references,
 * `last_error` is one of a fixed set of reason phrases (spec §2.3) — so this is
 * a table-size measure rather than an erasure one, and the window is chosen
 * for legibility rather than for a legal obligation.
 */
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

/**
 * Withdraws a question mail ("Send a question") still unsent seven days after
 * it was queued, the way deciding the request withdraws one: failed, so the
 * drain never sends it, with its payload (the question's only copy) blanked and
 * `last_error` left empty, as no send was attempted.
 *
 * A deployment without a mail server keeps every mail queued, and a question
 * that reaches somebody weeks later asks about a request they may have given
 * up on. Seven days is the console's promise (the rail says the question waits
 * seven days for a mail server, and the drain sends none older); on a
 * deployment that sends, a question that old has been failing to send for a
 * week. The request itself is left alone: whether it is still waiting for an
 * answer is a person's decision.
 */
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
