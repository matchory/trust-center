import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { rateLimit } from './db/schema';
import type { Db } from './db';

/** The identifier is hashed so the table never becomes an index of who asked for what. */
export function rateLimitKey(scope: string, identifier: string): string {
	const digest = createHash('sha256').update(identifier.trim().toLowerCase()).digest('hex');
	return `${scope}:${digest.slice(0, 32)}`;
}

export interface RateLimitResult {
	allowed: boolean;
	retryAfterSeconds: number;
}

/** One statement: with a read first, two concurrent callers could both pass the limit. */
export async function consumeRateLimit(
	db: Db,
	input: { key: string; limit: number; windowSeconds: number; cost?: number }
): Promise<RateLimitResult & { count: number }> {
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

	return { allowed: row.count <= input.limit, retryAfterSeconds: row.retryAfter, count: row.count };
}

export interface SpendResult extends RateLimitResult {
	remaining: number;
}

// The fit is the upsert's own condition on the locked row, so two callers cannot both pass. A
// refused call's `remaining` is an estimate.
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
