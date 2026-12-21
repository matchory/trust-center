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
import { shownSubprocessor } from './subprocessors';
import { hasTranslation } from './translated';
import { livePost } from './updates';

export type SearchKind = 'document' | 'control' | 'answer' | 'subprocessor' | 'update';

/**
 * The portal section a kind of hit lives in. The one place a kind is tied to a
 * section: the route drops a hit whose section is absent, the page groups and
 * heads results by it, and the tiebreak below orders kinds as the navigation
 * orders their sections.
 */
const SECTION: Record<SearchKind, PortalSectionKey> = {
	document: 'documents',
	control: 'controls',
	answer: 'faq',
	subprocessor: 'subprocessors',
	update: 'updates'
};

/** A kind's place in the navigation, as a literal for the statement's tiebreak. */
const kindOrder = (kind: SearchKind) =>
	sql.raw(String(PORTAL_SECTION_KEYS.indexOf(SECTION[kind]) + 1));

export interface SearchHit {
	kind: SearchKind;
	section: PortalSectionKey;
	id: string;
	title: string;
	/** Plain text, about 160 characters around the first match. Never markup. */
	excerpt: string | null;
	/** Locale-free path with its anchor; the page applies `localizePath`. */
	href: string;
	tier?: DocumentTier;
	status?: Exclude<ControlStatus, 'not_applicable'>;
	updateKind?: UpdateKind;
	publishedAt?: Date;
	/** The hit was found in the default locale because the visitor's had no translation. */
	isFallback: boolean;
	/** The locale the title and excerpt are written in. */
	locale: string;
}

export interface SearchResult {
	query: string;
	hits: SearchHit[];
	/** More than `LIMIT` rows matched; `hits` holds the first `LIMIT`. */
	truncated: boolean;
}

export const SEARCH_LIMIT = 50;
const MAX_QUERY = 200;
const EXCERPT = 160;
/** Added to the rank when the title alone matches, so a title beats any body-only match. */
const TITLE_BOOST = 1;

/**
 * Trim, collapse whitespace, cut at 200 code points. Control characters count as
 * whitespace: Postgres refuses a NUL byte in a text parameter, and nothing a
 * visitor types needs one. The cut is on code points, not UTF-16 units, so it
 * never leaves half a surrogate pair.
 */
export function normaliseQuery(raw: string): string {
	const collapsed = raw.replace(/[\p{Cc}\s]+/gu, ' ').trim();
	return Array.from(collapsed).slice(0, MAX_QUERY).join('').trim();
}

/** Letters and digits only: the one alphabet that can never be tsquery syntax. */
function words(text: string): string[] {
	return text
		.split(/\s+/)
		.map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
		.filter(Boolean);
}

/**
 * The last word, cleaned, when it is long enough to be a prefix worth matching,
 * and the query that came before it. Typing "penetr" finds "penetration": the
 * visitor has not finished the word.
 *
 * `head` is kept because the prefix is an alternative reading of the *last
 * word*, not of the query: "data processing agreem" means the first two words
 * and something starting with the third. On its own the prefix term matched
 * every row holding any word that starts that way.
 *
 * None for a last word the visitor excluded (`-secret`), whose prefix would
 * mean the opposite of what was typed, and none inside a quoted phrase, which
 * asks for those words exactly.
 */
function prefixTerm(query: string): { head: string; word: string } | null {
	if (query.includes('"')) return null;

	const tokens = query.split(' ');
	const last = tokens.at(-1) ?? '';
	if (last.startsWith('-')) return null;

	const word = words(last).join('');
	if (Array.from(word).length < 2) return null;

	return { head: tokens.slice(0, -1).join(' '), word };
}

/**
 * One translation of an owner row: the visitor's locale, else the default.
 * `LIMIT 1` over an ordering that puts the exact locale first is the same rule
 * `pickTranslation` applies in code, and it is what keeps a row from appearing
 * twice, once per locale.
 */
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

/**
 * The searchable vector of one row and of its title alone, so a title match can
 * be told from a body-only one.
 *
 * The `simple` configuration is deliberate: it lowercases and splits on word
 * boundaries and does no stemming and no stop-word removal, which is the one
 * behaviour that is right for English and German alike. An English stemmer
 * would mangle German, and a German one the reverse; a visitor typing a
 * product or a standard's name ("ISO 27001") needs the word as typed.
 */
function vectors(title: SQL, body: SQL): SQL {
	return sql`CROSS JOIN LATERAL (SELECT
		to_tsvector('simple', ${indexable(title)} || ' ' || ${indexable(body)}) AS vec,
		to_tsvector('simple', ${indexable(title)}) AS title_vec
	) v`;
}

/**
 * The text with every run of 512 or more non-space characters taken out.
 * Postgres ignores a word over 2047 bytes and raises a NOTICE saying so, once
 * per row per search, so one pasted blob in published content put a log line
 * on every search anyone made. A word is never longer than the run of
 * non-space characters it sits in, and 2048 bytes is at least 512 characters
 * (four bytes at most per character), so no word Postgres would refuse
 * survives; a 512-character run was never something a visitor searches for.
 * Three bounded pieces because a Postgres regex repeats at most 255 times.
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
	// The id scheme the Questions page uses on each <details>.
	answer: (slug) => `/faq#question-${slug}`,
	subprocessor: (slug) => `/subprocessors#subprocessor-${slug}`,
	update: (slug) => `/updates#update-${slug}`
};

/**
 * About 160 characters of `text` around the first query word it contains, or its
 * start when none does (the title matched). Cut on graphemes, so a flag or a
 * family emoji is never split; the result is plain text and only ever rendered
 * as text.
 */
function excerptOf(text: string, needles: readonly string[], locale: string): string | null {
	const flat = text.replace(/\s+/g, ' ').trim();
	if (flat === '') return null;

	const graphemes = Array.from(segmenter(locale, 'grapheme').segment(flat), (part) => part.segment);
	if (graphemes.length <= EXCERPT) return flat;

	// Lowercasing can change a string's length (a dotted capital I), and then an
	// index into it no longer points into `flat`: in that case start at the top.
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
		// Begin on a word, not in the middle of one.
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

/**
 * Searches the portal's public content in one statement: a `UNION ALL` over the
 * five kinds, each branch filtered by the predicate its list function filters
 * on (imported, not copied), ranked, ordered with a stable tiebreak and limited.
 * No index backs it: the tables are small and a sequential scan is the honest
 * cost of one round trip.
 *
 * The visitor's text reaches SQL only as bound parameters, including inside the
 * tsquery: `websearch_to_tsquery` never raises on user input, and the prefix
 * term is built from a cleaned word (letters and digits) with `:*` appended in
 * SQL, so no character the visitor typed can be tsquery syntax.
 *
 * `db.execute` does not apply postgres-js's type parsers, so every column is
 * read as text and converted here.
 */
export async function searchPortal(
	db: Db,
	input: { q: string; locale: string; defaultLocale: string }
): Promise<SearchResult> {
	const query = normaliseQuery(input.q);
	// A query with no letter or digit has no lexeme: Postgres would answer it with
	// a notice and no rows, so it is answered here without the statement.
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

	// Only a control the page draws a row for (`shownControl`), in a group that has a
	// name to draw.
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

	// Current and former alike, as the page lists both. What it shows of a row is
	// its name, legal entity, purpose, data and region; the hosting provider and
	// the country code are not on the page, so they are not searched.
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
		WHERE ${shownSubprocessor([input.locale, input.defaultLocale])} AND ${MATCH}`;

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

	// The query as typed, or the words before the last one together with
	// anything the last one begins. A single word is just its prefix: the head
	// is left out rather than parsed empty, because an empty tsquery raises a
	// NOTICE, and a single word is the commonest search there is.
	const prefixQuery = prefix && sql`to_tsquery('simple', ${prefix.word}::text || ':*')`;
	const tsquery = prefix
		? prefix.head
			? sql`websearch_to_tsquery('simple', ${query}) || (
				websearch_to_tsquery('simple', ${prefix.head}) && ${prefixQuery}
			)`
			: sql`websearch_to_tsquery('simple', ${query}) || ${prefixQuery}`
		: sql`websearch_to_tsquery('simple', ${query})`;

	// `querytree` is `T` for a query no positive word anchors ("-secret", or
	// "a or -b"): every row lacking a word would match it, which is the whole
	// portal rather than an answer. Such a query matches nothing instead.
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

	// Values read back from `db.execute` are text, not typed: a row carrying a tier,
	// status or kind this code does not know is dropped rather than cast, so what
	// the database says can never put an unlisted value on the page.
	const known = rows.filter(
		(row) =>
			(row.tier === null || (DOCUMENT_TIERS as readonly string[]).includes(row.tier)) &&
			(row.status === null || (SHOWN_CONTROL_STATUSES as readonly string[]).includes(row.status)) &&
			(row.update_kind === null || (UPDATE_KINDS as readonly string[]).includes(row.update_kind))
	);

	// Once for the page of hits, not once per hit.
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
