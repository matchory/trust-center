import { sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import {
	DOCUMENT_TIERS,
	PORTAL_SECTION_KEYS,
	SHOWN_CONTROL_STATUSES,
	UPDATE_KINDS,
	type ControlStatus,
	type DocumentTier,
	type PortalSectionKey,
	type UpdateKind
} from '../../content-types';
import { plainText, segmenter } from '../../markdown/plain';
import type { Db } from '../db';
import {
	answer,
	answerTranslation,
	control,
	controlGroup,
	controlGroupTranslation,
	controlTranslation,
	document,
	documentCategory,
	documentCategoryTranslation,
	documentTranslation,
	subprocessor,
	subprocessorTranslation,
	updatePost,
	updatePostTranslation
} from '../db/schema';
import { publicAnswer } from './answers';
import { shownControl } from './controls';
import { portalDocument } from './documents';
import { publishedSubprocessor } from './subprocessors';
import { hasTranslation } from './translated';
import { livePost } from './updates';

export type SearchKind = 'document' | 'control' | 'answer' | 'subprocessor' | 'update';

const SECTION: Record<SearchKind, PortalSectionKey> = {
	document: 'documents',
	control: 'controls',
	answer: 'faq',
	subprocessor: 'subprocessors',
	update: 'updates'
};

const kindOrder = (kind: SearchKind) =>
	sql.raw(String(PORTAL_SECTION_KEYS.indexOf(SECTION[kind]) + 1));

export interface SearchHit {
	kind: SearchKind;
	section: PortalSectionKey;
	id: string;
	title: string;
	excerpt: string | null;
	href: string;
	tier?: DocumentTier;
	status?: Exclude<ControlStatus, 'not_applicable'>;
	updateKind?: UpdateKind;
	publishedAt?: Date;
	isFallback: boolean;
	locale: string;
}

export interface SearchResult {
	query: string;
	hits: SearchHit[];
	truncated: boolean;
}

export const SEARCH_LIMIT = 50;
const MAX_QUERY = 200;
const EXCERPT = 160;
const TITLE_BOOST = 1;

/** Postgres refuses a NUL in a text parameter. Cut by code points, to keep surrogate pairs whole. */
export function normaliseQuery(raw: string): string {
	const collapsed = raw.replace(/[\p{Cc}\s]+/gu, ' ').trim();
	return Array.from(collapsed).slice(0, MAX_QUERY).join('').trim();
}

/** Letters and digits only, so no word can be tsquery syntax. */
function words(text: string): string[] {
	return text
		.split(/\s+/)
		.map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
		.filter(Boolean);
}

/** Not for an excluded last word (`-secret`), nor inside a quoted phrase. */
function prefixTerm(query: string): { head: string; word: string } | null {
	if (query.includes('"')) return null;

	const tokens = query.split(' ');
	const last = tokens.at(-1) ?? '';
	if (last.startsWith('-')) return null;

	const word = words(last).join('');
	if (Array.from(word).length < 2) return null;

	return { head: tokens.slice(0, -1).join(' '), word };
}

function translationOf(
	table: PgTable,
	foreignKey: PgColumn,
	locale: PgColumn,
	owner: PgColumn,
	input: { locale: string; defaultLocale: string }
): SQL {
	return sql`CROSS JOIN LATERAL (
		SELECT * FROM ${table}
		WHERE ${foreignKey} = ${owner} AND ${locale} IN (${input.locale}, ${input.defaultLocale})
		ORDER BY (${locale} = ${input.locale}) DESC
		LIMIT 1
	) t`;
}

/** `simple`, not a stemmer: an English one would mangle German, and the reverse. */
function vectors(title: SQL, body: SQL): SQL {
	return sql`CROSS JOIN LATERAL (SELECT
		to_tsvector('simple', ${indexable(title)} || ' ' || ${indexable(body)}) AS vec,
		to_tsvector('simple', ${indexable(title)}) AS title_vec
	) v`;
}

/**
 * Drops runs of 512 or more non-space characters: Postgres raises a NOTICE per row for a word over
 * 2047 bytes. In three pieces because its regex repeats at most 255 times.
 */
export function indexable(text: SQL): SQL {
	return sql`regexp_replace(coalesce(${text}, ''), '\\S{255}\\S{255}\\S{2,}', ' ', 'g')`;
}

const MATCH = sql.raw('v.vec @@ q.tsq');
const RANK = sql.raw(
	`ts_rank(v.vec, q.tsq) + CASE WHEN v.title_vec @@ q.tsq THEN ${TITLE_BOOST} ELSE 0 END`
);

const NONE = sql`NULL::text`;

interface Row extends Record<string, string | null> {
	kind: SearchKind;
	id: string;
	title: string;
	source: string | null;
	slug: string;
	tier: string | null;
	status: string | null;
	update_kind: string | null;
	published_at: string | null;
	locale: string;
	is_fallback: string;
}

const HREF: Record<SearchKind, (slug: string) => string> = {
	document: (slug) => `/documents#document-${slug}`,
	control: (slug) => `/controls#control-${slug}`,
	answer: (slug) => `/faq#question-${slug}`,
	subprocessor: (slug) => `/subprocessors#subprocessor-${slug}`,
	update: (slug) => `/updates#update-${slug}`
};

function excerptOf(text: string, needles: readonly string[], locale: string): string | null {
	const flat = text.replace(/\s+/g, ' ').trim();
	if (flat === '') return null;

	const graphemes = Array.from(segmenter(locale, 'grapheme').segment(flat), (part) => part.segment);
	if (graphemes.length <= EXCERPT) return flat;

	// Lowercasing can change the length (a dotted capital I), which would shift every index.
	const lower = flat.toLowerCase();
	let at = -1;
	if (lower.length === flat.length) {
		for (const word of needles) {
			const found = lower.indexOf(word);
			if (found >= 0 && (at < 0 || found < at)) at = found;
		}
	}

	let start = 0;
	if (at >= 0) {
		let offset = 0;
		let index = 0;
		while (index < graphemes.length && offset + graphemes[index]!.length <= at) {
			offset += graphemes[index]!.length;
			index++;
		}
		start = Math.max(0, index - 50);
		const space = start > 0 ? graphemes.indexOf(' ', start) : -1;
		if (space >= 0 && space < index) start = space + 1;
	}

	const end = Math.min(graphemes.length, start + EXCERPT);
	const kept = graphemes
		.slice(start, end)
		.join('')
		.replace(/[\s,;:]+$/, '');
	return `${start > 0 ? '…' : ''}${kept}${end < graphemes.length ? '…' : ''}`;
}

/** `db.execute` applies no type parsers, so every column is read as text. */
export async function searchPortal(
	db: Db,
	input: { q: string; locale: string; defaultLocale: string }
): Promise<SearchResult> {
	const query = normaliseQuery(input.q);
	// Without a lexeme Postgres raises a NOTICE.
	if (!/[\p{L}\p{N}]/u.test(query)) return { query, hits: [], truncated: false };

	const prefix = prefixTerm(query);
	const locales = { locale: input.locale, defaultLocale: input.defaultLocale };

	const documents = sql`
		SELECT 'document' AS kind, ${kindOrder('document')} AS kind_order, ${document.id}::text AS id, t.title AS title,
			t.summary AS source, ${document.slug} AS slug, ${document.tier} AS tier,
			${NONE} AS status, ${NONE} AS update_kind, ${NONE} AS published_at,
			t.locale AS locale, (t.locale <> ${input.locale})::text AS is_fallback, ${RANK} AS rank
		FROM q
		CROSS JOIN ${document}
		INNER JOIN ${documentCategory} ON ${document.categoryId} = ${documentCategory.id}
		${translationOf(documentTranslation, documentTranslation.documentId, documentTranslation.locale, document.id, locales)}
		${vectors(sql`t.title`, sql`t.summary`)}
		WHERE ${portalDocument()}
			AND ${hasTranslation(documentCategoryTranslation, documentCategoryTranslation.categoryId, documentCategoryTranslation.locale, documentCategory.id, locales)}
			AND ${MATCH}`;

	const controls = sql`
		SELECT 'control' AS kind, ${kindOrder('control')} AS kind_order, ${control.id}::text AS id, t.title AS title,
			t.description AS source, ${control.slug} AS slug, ${NONE} AS tier,
			${control.status} AS status, ${NONE} AS update_kind, ${NONE} AS published_at,
			t.locale AS locale, (t.locale <> ${input.locale})::text AS is_fallback, ${RANK} AS rank
		FROM q
		CROSS JOIN ${control}
		INNER JOIN ${controlGroup} ON ${control.groupId} = ${controlGroup.id}
		${translationOf(controlTranslation, controlTranslation.controlId, controlTranslation.locale, control.id, locales)}
		${vectors(sql`t.title`, sql`t.description`)}
		WHERE ${shownControl()}
			AND ${hasTranslation(controlGroupTranslation, controlGroupTranslation.groupId, controlGroupTranslation.locale, controlGroup.id, locales)}
			AND ${MATCH}`;

	const answers = sql`
		SELECT 'answer' AS kind, ${kindOrder('answer')} AS kind_order, ${answer.id}::text AS id, t.question AS title,
			t.answer AS source, ${answer.slug} AS slug, ${NONE} AS tier,
			${NONE} AS status, ${NONE} AS update_kind, ${NONE} AS published_at,
			t.locale AS locale, (t.locale <> ${input.locale})::text AS is_fallback, ${RANK} AS rank
		FROM q
		CROSS JOIN ${answer}
		${translationOf(answerTranslation, answerTranslation.answerId, answerTranslation.locale, answer.id, locales)}
		${vectors(sql`t.question`, sql`t.answer`)}
		WHERE ${publicAnswer()} AND ${MATCH}`;

	const subprocessors = sql`
		SELECT 'subprocessor' AS kind, ${kindOrder('subprocessor')} AS kind_order, ${subprocessor.id}::text AS id,
			${subprocessor.name} AS title, t.purpose || ' ' || t.data_categories AS source,
			${subprocessor.slug} AS slug, ${NONE} AS tier,
			${NONE} AS status, ${NONE} AS update_kind, ${NONE} AS published_at,
			t.locale AS locale, (t.locale <> ${input.locale})::text AS is_fallback, ${RANK} AS rank
		FROM q
		CROSS JOIN ${subprocessor}
		${translationOf(subprocessorTranslation, subprocessorTranslation.subprocessorId, subprocessorTranslation.locale, subprocessor.id, locales)}
		${vectors(sql`${subprocessor.name}`, sql`${subprocessor.legalEntity} || ' ' || ${subprocessor.region} || ' ' || t.purpose || ' ' || t.data_categories`)}
		WHERE ${publishedSubprocessor()} AND ${MATCH}`;

	const updates = sql`
		SELECT 'update' AS kind, ${kindOrder('update')} AS kind_order, ${updatePost.id}::text AS id, t.title AS title,
			t.body AS source, ${updatePost.slug} AS slug, ${NONE} AS tier,
			${NONE} AS status, ${updatePost.kind} AS update_kind,
			to_char(${updatePost.publishedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published_at,
			t.locale AS locale, (t.locale <> ${input.locale})::text AS is_fallback, ${RANK} AS rank
		FROM q
		CROSS JOIN ${updatePost}
		${translationOf(updatePostTranslation, updatePostTranslation.postId, updatePostTranslation.locale, updatePost.id, locales)}
		${vectors(sql`t.title`, sql`t.body`)}
		WHERE ${livePost()} AND ${MATCH}`;

	// A single word has no head: an empty tsquery raises a NOTICE.
	const prefixQuery = prefix && sql`to_tsquery('simple', ${prefix.word}::text || ':*')`;
	const tsquery = prefix
		? prefix.head
			? sql`websearch_to_tsquery('simple', ${query}) || (
				websearch_to_tsquery('simple', ${prefix.head}) && ${prefixQuery}
			)`
			: sql`websearch_to_tsquery('simple', ${query}) || ${prefixQuery}`
		: sql`websearch_to_tsquery('simple', ${query})`;

	// `T` marks a query of exclusions only ("-secret"), which would match the whole portal.
	const rows = (await db.execute(sql`
		WITH q AS (
			SELECT tsq FROM (SELECT ${tsquery} AS tsq) typed WHERE querytree(tsq) <> 'T'
		)
		SELECT kind, id, title, source, slug, tier, status, update_kind, published_at, locale, is_fallback
		FROM (
			${documents} UNION ALL ${controls} UNION ALL ${answers}
			UNION ALL ${subprocessors} UNION ALL ${updates}
		) hits
		ORDER BY rank DESC, kind_order, title, id
		LIMIT ${SEARCH_LIMIT + 1}
	`)) as unknown as Row[];

	const known = rows.filter(
		(row) =>
			(row.tier === null || (DOCUMENT_TIERS as readonly string[]).includes(row.tier)) &&
			(row.status === null || (SHOWN_CONTROL_STATUSES as readonly string[]).includes(row.status)) &&
			(row.update_kind === null || (UPDATE_KINDS as readonly string[]).includes(row.update_kind))
	);

	const needles = words(query.toLowerCase());
	const hits = known.slice(0, SEARCH_LIMIT).map((row): SearchHit => {
		const text =
			row.source === null ? null : row.kind === 'update' ? plainText(row.source) : row.source;

		return {
			kind: row.kind,
			section: SECTION[row.kind],
			id: row.id,
			title: row.title,
			excerpt: text === null ? null : excerptOf(text, needles, row.locale),
			href: HREF[row.kind](row.slug),
			...(row.tier !== null && { tier: row.tier as DocumentTier }),
			...(row.status !== null && { status: row.status as SearchHit['status'] }),
			...(row.update_kind !== null && { updateKind: row.update_kind as UpdateKind }),
			...(row.published_at !== null && { publishedAt: new Date(row.published_at) }),
			isFallback: row.is_fallback === 'true',
			locale: row.locale
		};
	});

	return { query, hits, truncated: known.length > SEARCH_LIMIT };
}
