import { sql } from 'drizzle-orm';
import { blockedGrants } from '../access/blocked';
import { expiringSoon } from '../access/expiry';
import { openRequestSummary } from '../access/requests';
import { windowStart } from '../analytics';
import { accessGrant } from '../db/schema';
import type { AnalyticsWindow } from '../../analytics-types';
import type { Db } from '../db';

/**
 * §8.1's window for the "net change" sub-line, and it reuses the dashboard's
 * own list rather than a bare literal: `ANALYTICS_WINDOWS` exists because a
 * second copy of that list is a mismatch nobody can see.
 */
const NET_WINDOW_DAYS = 30 satisfies AnalyticsWindow;

/** §8.1's window for the expiry tile, and the one A1 labels. */
export const EXPIRING_WINDOW_DAYS = 7;

export interface OverviewTiles {
	waiting: { count: number; oldestAt: Date | null };
	activeGrants: { count: number; net30: number };
	expiring: { count: number; nearest: { name: string; expiresAt: Date }[] };
	blocked: { count: number };
}

/**
 * Spec §8.1's four tiles, in one round trip.
 *
 * Every number here is somebody else's predicate: the open set is
 * `openRequestSummary`, the expiring set is `expiringSoon`, the blocked set is
 * §4's `blockedGrants`. That is deliberate — a tile that computed its own
 * would eventually disagree with the screen it links to, and the disagreement
 * would be public.
 */
export async function overviewTiles(
	db: Db,
	options: { locales: readonly string[]; now?: Date }
): Promise<OverviewTiles> {
	const now = options.now ?? new Date();
	// `windowStart`, not arithmetic here — §8.1 says this tile reuses the
	// analytics window helper, and every dashboard query already starts there.
	const since = windowStart(NET_WINDOW_DAYS, now);

	// Bound as text with an explicit cast, never as a `Date`. A raw `sql`
	// template hands the value straight to postgres-js, which declares it
	// `timestamptz` (oid 1184) and then refuses the JS Date it was given —
	// `ERR_INVALID_ARG_TYPE`, at runtime, with the query already built. The
	// query builder's own comparisons map Dates properly; these three counts
	// are one statement precisely because they share a scan, so they pay the
	// raw template's price and say so.
	const nowText = sql`${now.toISOString()}::timestamptz`;
	const sinceText = sql`${since.toISOString()}::timestamptz`;

	const [waiting, grants, expiring, blocked] = await Promise.all([
		openRequestSummary(db),
		// One statement for three counts over the same table: live now, started
		// in the window, ended in the window. `::int` on each, or `int8` arrives
		// as a string.
		db
			.select({
				live: sql<number>`count(*) FILTER (
					WHERE ${accessGrant.revokedAt} IS NULL
					  AND ${accessGrant.expiresAt} IS NOT NULL
					  AND ${accessGrant.expiresAt} > ${nowText}
				)::int`,
				started: sql<number>`count(*) FILTER (WHERE ${accessGrant.grantedAt} >= ${sinceText})::int`,
				// A grant leaves the live set two ways, and both count. One that
				// was revoked *and* expired inside the window counts once, by the
				// revocation — that is the event that ended it.
				ended: sql<number>`count(*) FILTER (
					WHERE ${accessGrant.revokedAt} >= ${sinceText}
					   OR (${accessGrant.revokedAt} IS NULL
					       AND ${accessGrant.expiresAt} >= ${sinceText}
					       AND ${accessGrant.expiresAt} <= ${nowText})
				)::int`
			})
			.from(accessGrant),
		expiringSoon(db, { days: EXPIRING_WINDOW_DAYS }),
		blockedGrants(db, options.locales)
	]);

	const row = grants[0];

	return {
		waiting,
		activeGrants: {
			count: row?.live ?? 0,
			net30: (row?.started ?? 0) - (row?.ended ?? 0)
		},
		expiring: {
			count: expiring.length,
			// `expiringSoon` orders by expiry ascending, so the nearest two are
			// the first two — the sub-line names who to talk to first.
			nearest: expiring.slice(0, 2).map((grant) => ({
				name: grant.name,
				expiresAt: grant.expiresAt
			}))
		},
		blocked: { count: blocked.size }
	};
}
