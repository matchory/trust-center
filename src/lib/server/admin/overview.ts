import { sql } from 'drizzle-orm';
import { blockedGrants } from '../access/blocked';
import { EXPIRING_WINDOW_DAYS } from '#lib/admin-types.ts';
import { expiringSoon } from '../access/expiry';
import { grantStartedAt } from '../access/grant-state';
import { openRequestSummary } from '../access/queue';
import { activityIdsFit } from '../audit/stream';
import { archiveMode, auditSinkBacklog } from '../auditsink/status';
import { windowStart } from '../analytics';
import { listExpiringContent } from '../content/expiry';
import { listDueReviews } from '../content/reviews';
import { accessGrant } from '../db/schema';
import { getConfig } from '../config';
import { surfaceOpen } from '../http/agent-surface';
import { failingJobs } from '../jobs/health';
import { countUndelivered } from '../mail/undelivered';
import { countOverdueRecords } from '../nda/undrawn';
import { listPendingActions } from '../ops/pending';
import { attentionItems } from './attention';
import type { AttentionItem } from './attention';
import type { Db } from '../db';

const NET_WINDOW_DAYS = 30;

export { EXPIRING_WINDOW_DAYS };

export interface OverviewTiles {
	waiting: { count: number; oldestAt: Date | null };
	activeGrants: { count: number; net30: number };
	expiring: { count: number; nearest: { name: string; expiresAt: Date }[] };
	blocked: { count: number };
}

export interface PortalStatus {
	lastPublishedAt: Date | null;
	sinkMode: ReturnType<typeof archiveMode>;
	sinkBehindSince: Date | null;
	eventsStopped: boolean;
	untranslated: number;
}

export interface OverviewSnapshot {
	tiles: OverviewTiles;
	attention: AttentionItem[];
	portal: PortalStatus;
}

/** Listed by hand, so groupings such as `document_category` are not counted. */
const TRANSLATED: { table: string; translations: string; fk: string }[] = [
	{ table: 'document', translations: 'document_translation', fk: 'document_id' },
	{ table: 'control', translations: 'control_translation', fk: 'control_id' },
	{ table: 'certification', translations: 'certification_translation', fk: 'certification_id' },
	{
		table: 'posture_statement',
		translations: 'posture_statement_translation',
		fk: 'statement_id'
	},
	{ table: 'subprocessor', translations: 'subprocessor_translation', fk: 'subprocessor_id' },
	{ table: 'answer', translations: 'answer_translation', fk: 'answer_id' },
	{ table: 'update_post', translations: 'update_post_translation', fk: 'post_id' },
	{ table: 'nda_template', translations: 'nda_template_translation', fk: 'template_id' }
];

async function translationGaps(db: Db, locales: readonly string[]): Promise<number> {
	// drizzle binds a JS array as one parameter, which Postgres refuses in `= ANY()`.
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

	const rows = (await db.execute(
		sql`SELECT sum(missing)::int AS total FROM (${sql.join(union, sql` UNION ALL `)}) u`
	)) as unknown as { total: number | null }[];

	return rows[0]?.total ?? 0;
}

async function lastPublishedAt(db: Db): Promise<Date | null> {
	// As text, because `db.execute` applies no type parsers. By `seq`, because timestamps can tie.
	const rows = (await db.execute(sql`
		SELECT at::text AS at
		FROM audit_event
		WHERE action LIKE '%.published'
		ORDER BY seq DESC
		LIMIT 1
	`)) as unknown as { at: string }[];

	return rows[0] ? new Date(rows[0].at) : null;
}

export async function overviewSnapshot(
	db: Db,
	options: {
		locales: readonly string[];
		now?: Date;
		staffId?: string;
		locale?: string;
	}
): Promise<OverviewSnapshot> {
	const now = options.now ?? new Date();
	const since = windowStart(NET_WINDOW_DAYS, now);

	// postgres-js refuses a Date bound through a raw `sql` template, so these are text with a cast.
	const nowText = sql`${now.toISOString()}::timestamptz`;
	const sinceText = sql`${since.toISOString()}::timestamptz`;

	const [
		waiting,
		grants,
		expiring,
		blocked,
		backlog,
		idsFit,
		published,
		untranslated,
		pending,
		content,
		reviews,
		jobs,
		mail,
		overdueRecords
	] = await Promise.all([
		openRequestSummary(db),
		// `::int`, because `int8` arrives as a string.
		db
			.select({
				// A null `expires_at` is a grant waiting on an acceptance, which the comparison excludes.
				live: sql<number>`count(*) FILTER (
					WHERE ${accessGrant.revokedAt} IS NULL
					  AND ${accessGrant.expiresAt} > ${nowText}
				)::int`,
				started: sql<number>`count(*) FILTER (WHERE ${grantStartedAt} >= ${sinceText})::int`,
				ended: sql<number>`count(*) FILTER (
					WHERE (${accessGrant.revokedAt} >= ${sinceText} AND ${grantStartedAt} IS NOT NULL)
					   OR (${accessGrant.revokedAt} IS NULL
					       AND ${accessGrant.expiresAt} >= ${sinceText}
					       AND ${accessGrant.expiresAt} <= ${nowText})
				)::int`
			})
			.from(accessGrant),
		expiringSoon(db, { days: EXPIRING_WINDOW_DAYS }),
		blockedGrants(db, options.locales),
		auditSinkBacklog(db),
		activityIdsFit(db),
		lastPublishedAt(db),
		translationGaps(db, options.locales),
		// With both agent switches off `/admin/agents` is a 404, so there is nothing to link to.
		options.staffId && surfaceOpen('either', getConfig())
			? listPendingActions(db, { staffId: options.staffId, now, locale: options.locale })
			: [],
		listExpiringContent(db, {
			locales: options.locales,
			defaultLocale: getConfig().defaultLocale,
			now
		}),
		listDueReviews(db, { defaultLocale: getConfig().defaultLocale, now }),
		failingJobs(db),
		countUndelivered(db),
		countOverdueRecords(db)
	]);

	const row = grants[0];

	return {
		tiles: {
			waiting,
			activeGrants: {
				count: row?.live ?? 0,
				net30: (row?.started ?? 0) - (row?.ended ?? 0)
			},
			expiring: {
				count: expiring.length,
				nearest: expiring.slice(0, 2).map((grant) => ({
					name: grant.name,
					expiresAt: grant.expiresAt
				}))
			},
			blocked: { count: blocked.size }
		},
		attention: attentionItems({
			blocked,
			expiring,
			eventsStopped: !idsFit,
			backlog,
			mailOff: !getConfig().mail.smtpUrl,
			jobs,
			mail,
			overdueRecords,
			pending,
			content,
			reviews
		}),
		portal: {
			lastPublishedAt: published,
			sinkMode: archiveMode(),
			sinkBehindSince: backlog?.oldestAt ?? null,
			eventsStopped: !idsFit,
			untranslated
		}
	};
}
