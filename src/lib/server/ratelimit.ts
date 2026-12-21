import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { rateLimit } from './db/schema';
import type { Db } from './db';

/**
 * The scope prefix stays readable so an operator reading the table can tell
 * which limiter a row belongs to; the identifier is hashed so the table never
 * becomes an index of who asked for what.
 */
export function rateLimitKey(scope: string, identifier: string): string {
	const digest = createHash('sha256').update(identifier.trim().toLowerCase()).digest('hex');
	return `${scope}:${digest.slice(0, 32)}`;
}

export interface RateLimitResult {
	allowed: boolean;
	retryAfterSeconds: number;
}

/**
 * One statement, no read-then-write. The upsert either starts a new window
 * (because none exists, or the stored one has aged out) or increments the
 * current one, and returns the resulting count. Two concurrent callers
 * therefore cannot both observe "count 2, limit 3" and both proceed to 4 —
 * which is the failure mode that makes a limiter decorative.
 *
 * Counters live in Postgres rather than in memory because multi-replica is a
 * supported deployment (RUN_MIGRATIONS=false exists for it), and a per-replica
 * counter is not a limit.
 *
 * `cost` is for a limit on how much one caller does rather than on how often it
 * asks — fifty invitations in one submit count as fifty. A refused attempt has
 * still been counted, as every attempt is.
 */
export async function consumeRateLimit(
	db: Db,
	input: { key: string; limit: number; windowSeconds: number; cost?: number }
): Promise<RateLimitResult & { count: number }> {
	// What this call spends: one, unless one request carries several units of
	// what the limit counts (a batch of MCP messages, a list of invitations).
	const cost = input.cost ?? 1;
	const window = sql`make_interval(secs => ${input.windowSeconds})`;

	const rows = await db
		.insert(rateLimit)
		.values({ key: input.key, windowStart: sql`now()`, count: cost })
		.onConflictDoUpdate({
			target: rateLimit.key,
			set: {
				windowStart: sql`CASE WHEN ${rateLimit.windowStart} + ${window} <= now()
				                      THEN now() ELSE ${rateLimit.windowStart} END`,
				count: sql`CASE WHEN ${rateLimit.windowStart} + ${window} <= now()
				                THEN ${cost} ELSE ${rateLimit.count} + ${cost} END`
			}
		})
		.returning({
			count: rateLimit.count,
			retryAfter: sql<number>`
				GREATEST(0, CEIL(EXTRACT(EPOCH FROM
					(${rateLimit.windowStart} + ${window}) - now()
				)))::int
			`
		});

	const row = rows[0];
	if (!row) throw new Error('rate limit upsert returned no row');

	// `count` is the window's total after this call: the one caller whose cost
	// carried it past the limit can tell it was the first refused.
	return { allowed: row.count <= input.limit, retryAfterSeconds: row.retryAfter, count: row.count };
}

export interface SpendResult extends RateLimitResult {
	/** What the window still admits after this call. */
	remaining: number;
}

/**
 * `consumeRateLimit` for a limit whose refusal must cost nothing: the cost is
 * counted only if all of it fits, and a refused call leaves the count where it
 * was. For a limit on how much a person sends (the hourly invitation limit),
 * where a refused submit sent nothing and should not use up what is left.
 *
 * Still one statement and no read-then-write. The fit is the upsert's own
 * condition, evaluated on the row it has locked: two concurrent callers cannot
 * both see room for themselves, because the second is evaluated against the
 * first's count. A refused call's `remaining` is read from the statement's
 * snapshot instead, as the upsert returns nothing when it writes nothing, so a
 * concurrent spend can make it an over-estimate; it is only ever reported, and
 * nothing is decided on it.
 */
export async function consumeRateLimitIfItFits(
	db: Db,
	input: { key: string; limit: number; windowSeconds: number; cost: number }
): Promise<SpendResult> {
	const window = sql`make_interval(secs => ${input.windowSeconds})`;
	const aged = sql`rate_limit.window_start + ${window} <= now()`;

	// Read as text: `db.execute` applies no type parsers.
	const rows = (await db.execute(sql`
		WITH charged AS (
			INSERT INTO rate_limit (key, window_start, count)
			SELECT ${input.key}, now(), ${input.cost}::int
			WHERE ${input.cost}::int <= ${input.limit}::int
			ON CONFLICT (key) DO UPDATE SET
				window_start = CASE WHEN ${aged} THEN now() ELSE rate_limit.window_start END,
				count = CASE WHEN ${aged} THEN excluded.count
				             ELSE rate_limit.count + excluded.count END
			WHERE CASE WHEN ${aged} THEN 0 ELSE rate_limit.count END + excluded.count
			      <= ${input.limit}::int
			RETURNING count, window_start
		),
		current AS (
			SELECT count, window_start FROM rate_limit
			WHERE key = ${input.key} AND NOT (${aged})
		),
		used AS (
			SELECT (SELECT count(*) FROM charged) > 0 AS allowed,
			       COALESCE((SELECT count FROM charged), (SELECT count FROM current), 0) AS count,
			       COALESCE((SELECT window_start FROM charged),
			                (SELECT window_start FROM current)) AS window_start
		)
		SELECT allowed::text AS allowed,
		       count::text AS count,
		       COALESCE(GREATEST(0, CEIL(EXTRACT(EPOCH FROM
		           (window_start + ${window}) - now()
		       )))::int, 0)::text AS "retryAfter"
		FROM used
	`)) as unknown as { allowed: string; count: string; retryAfter: string }[];

	const row = rows[0];
	if (!row) throw new Error('rate limit spend returned no row');

	return {
		allowed: row.allowed === 'true',
		remaining: Math.max(0, input.limit - Number(row.count)),
		retryAfterSeconds: Number(row.retryAfter)
	};
}

/**
 * Gives back what `consumeRateLimitIfItFits` charged for work that was then
 * not done: an invitation an address was refused, after the submit's whole
 * cost had been counted up front. One statement, never below zero, and only
 * inside the window the charge was made in: a window that has since rolled
 * over owes nothing.
 */
export async function refundRateLimit(
	db: Db,
	input: { key: string; windowSeconds: number; cost: number }
): Promise<void> {
	if (input.cost <= 0) return;
	await db.execute(sql`
		UPDATE rate_limit
		SET count = GREATEST(0, count - ${input.cost}::int)
		WHERE key = ${input.key}
			AND window_start + make_interval(secs => ${input.windowSeconds}) > now()
	`);
}
