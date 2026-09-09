import { sql } from 'drizzle-orm';
import { blockedGrants } from '../access/blocked';
import { expiringSoon } from '../access/expiry';
import {
	listRequestsForAdmin,
	openRequestSummary,
	OPEN_REQUEST_STATUSES
} from '../access/requests';
import { auditSinkBacklog } from '../auditsink/status';
import { windowStart } from '../analytics';
import { accessGrant } from '../db/schema';
import type { AnalyticsWindow } from '../../analytics-types';
import type { AdminRequestRow } from '../access/requests';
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

export interface PortalStatus {
	/** The newest content publish, or null on a deployment that has published nothing. */
	lastPublishedAt: Date | null;
	/** Null when the sink is off, which is the default. */
	sinkBehindSince: Date | null;
	/** Records missing a translation in at least one enabled locale. */
	untranslated: number;
}

/**
 * The seven translated content types, as `(record table, translation table,
 * foreign key)`.
 *
 * Written out rather than derived from the schema: a type added later must be
 * a deliberate line here, because the alternative — walking every
 * `*Translation` export — would silently start counting `document_category`
 * and `control_group`, which are groupings an operator does not publish.
 *
 * Every name here was read off `src/lib/server/db/schema/`, not inferred. Two
 * of the foreign keys do not follow from their table's name — `post_id` on
 * `update_post_translation` and `template_id` on `nda_template_translation` —
 * and a wrong one here produces a query that runs and quietly counts the wrong
 * thing rather than one that errors.
 */
const TRANSLATED: { table: string; translations: string; fk: string }[] = [
	{ table: 'document', translations: 'document_translation', fk: 'document_id' },
	{ table: 'control', translations: 'control_translation', fk: 'control_id' },
	{ table: 'certification', translations: 'certification_translation', fk: 'certification_id' },
	{ table: 'subprocessor', translations: 'subprocessor_translation', fk: 'subprocessor_id' },
	{ table: 'answer', translations: 'answer_translation', fk: 'answer_id' },
	{ table: 'update_post', translations: 'update_post_translation', fk: 'post_id' },
	{ table: 'nda_template', translations: 'nda_template_translation', fk: 'template_id' }
];

/**
 * Spec §8.3. Three independent reads, and the completeness count is the only
 * one with real cost: naively one query per type on the page an operator hits
 * most, so it is one `UNION ALL` of counts instead. If it appears on a
 * hot-path measurement afterwards, it is the first thing here to cache.
 */
export async function portalStatus(db: Db, locales: readonly string[]): Promise<PortalStatus> {
	// An `IN` list of bound parameters, not `= ANY(${locales})`: drizzle binds a
	// JS array as one parameter and Postgres refuses it — "op ANY/ALL (array)
	// requires array on right side". Each locale is still a parameter, so
	// nothing here is interpolated.
	const enabled = sql.join(
		locales.map((locale) => sql`${locale}`),
		sql`, `
	);

	const union = TRANSLATED.map(
		(type) => sql`
			SELECT count(*)::int AS missing
			FROM ${sql.raw(type.table)} r
			WHERE (
				SELECT count(DISTINCT t.locale)
				FROM ${sql.raw(type.translations)} t
				WHERE t.${sql.raw(type.fk)} = r.id
				  AND t.locale IN (${enabled})
			) < ${locales.length}
		`
	);

	const [published, backlog, missing] = await Promise.all([
		// The newest content publish of any type. There is no portal-wide
		// action — `resolveMetaAction` composes `${type}.published` per type —
		// and inventing one would mean a second audit row on every publish,
		// forever, for a timestamp already derivable. Action names are permanent
		// once written (CLAUDE.md), which is what makes the suffix safe to match.
		//
		// `at`, which is what the column is called — and read as text, because
		// `db.execute` does not apply postgres-js's type parsers and a
		// `timestamptz` would otherwise arrive as Postgres text unannounced.
		//
		// Ordered by `seq`, not by `at`: the sequence is what `audit_event`
		// orders by everywhere else, because two events sharing a timestamp
		// order nondeterministically without it.
		db.execute(sql`
			SELECT at::text AS at
			FROM audit_event
			WHERE action LIKE '%.published'
			ORDER BY seq DESC
			LIMIT 1
		`) as unknown as Promise<{ at: string }[]>,
		auditSinkBacklog(db),
		db.execute(
			sql`SELECT sum(missing)::int AS total FROM (${sql.join(union, sql` UNION ALL `)}) u`
		) as unknown as Promise<{ total: number | null }[]>
	]);

	return {
		lastPublishedAt: published[0] ? new Date(published[0].at) : null,
		sinkBehindSince: backlog?.oldestAt ?? null,
		untranslated: missing[0]?.total ?? 0
	};
}

export const REQUEST_SEGMENTS = ['pending', 'decided', 'all'] as const;
export type RequestSegment = (typeof REQUEST_SEGMENTS)[number];

/**
 * The newest few requests, for the Overview's embedded table (§8.4).
 *
 * `listRequestsForAdmin` already excludes `unverified` and already orders by
 * newest, so this filters and caps rather than querying again — the Overview
 * must not hold a second idea of what the queue contains.
 *
 * The segments follow §8.5.1's resolution: *open* is `pending` plus
 * `info_requested`, and an auto-approved row is decided, which is where A2's
 * own subtitle puts it.
 *
 * Filtered in memory because the source lists every request there has ever
 * been. That is the console's front door, so if the list grows enough to
 * matter the fix is a limit and a status filter pushed into
 * `listRequestsForAdmin` — not a second query here that could disagree with
 * the queue.
 */
export async function recentRequests(
	db: Db,
	options: { segment: RequestSegment; limit: number }
): Promise<AdminRequestRow[]> {
	const rows = await listRequestsForAdmin(db);
	const open = new Set<string>(OPEN_REQUEST_STATUSES);

	const matching =
		options.segment === 'all'
			? rows
			: rows.filter((row) =>
					options.segment === 'pending' ? open.has(row.status) : !open.has(row.status)
				);

	return matching.slice(0, options.limit);
}
