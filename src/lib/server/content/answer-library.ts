import { sql, type SQL } from 'drizzle-orm';
import { normalizeQuestion } from '../../answers/normalize';
import type { AnswerState } from '../../answers/state';
import { type AnswerTier, type Framework, isAnswerTier } from '../../content-types';
import type { Db } from '../db';
import {
	answer,
	answerFrameworkRef,
	answerOutcome,
	answerTranslation,
	answerVariant
} from '../db/schema';
import { answerStates } from './answers';
import { indexable } from './search';

export const MATCHED_ON = ['framework', 'question', 'variant', 'text'] as const;
export type MatchedOn = (typeof MATCHED_ON)[number];

export interface LibraryCandidate {
	answerId: string;
	slug: string;
	question: string;
	answer: string;
	/** The locale the question and answer are written in. */
	locale: string;
	/** Found in the default locale because the requested one has no translation. */
	isFallback: boolean;
	tier: AnswerTier;
	published: boolean;
	matchedOn: MatchedOn;
	/** The full-text rank; 0 when the answer was found by framework or exact question alone. */
	rank: number;
	state: AnswerState;
}

/**
 * The stemming configuration of a locale. Only the two the portal ships
 * catalogs for: a locale without one is matched by the `simple` configuration
 * alone, which is what portal search does for every locale.
 */
const STEMMING: Partial<Record<string, string>> = { de: 'german', en: 'english' };

/**
 * `normalizeQuestion` written in SQL, for the canonical question, which is not
 * stored normalised. Postgres' `lower` and `\s` follow the database's locale
 * where JavaScript's follow Unicode; the two agree on the text a questionnaire
 * holds, and a disagreement costs an exact match, which the full-text match
 * still finds.
 */
const normalized = (text: SQL) =>
	sql`regexp_replace(btrim(regexp_replace(lower(normalize(${text}, NFKC)), '\\s+', ' ', 'g')), '[?!.:;\\s]+$', '')`;

/**
 * Any of the question's words, in one configuration. `plainto_tsquery` never
 * raises on what it is given, and its AND becomes OR because a questionnaire
 * sentence of 25 words shares only a few with the answer that fits it.
 * `plainto_tsquery` itself raises a NOTICE when the text has no lexeme in this
 * configuration (stop words or punctuation only), so it is called only when
 * `to_tsvector`, which says nothing, found one: the arm of a `CASE` whose test
 * is false is not evaluated, nor folded at planning.
 */
function anyWord(config: SQL, text: SQL): SQL {
	return sql`CASE WHEN length(to_tsvector(${config}, ${text})) > 0
		THEN replace(plainto_tsquery(${config}, ${text})::text, '&', '|')::tsquery END`;
}

/**
 * The most of an answer's variants search reads, in characters: the cap on
 * variants (200 of at most 500) times their length. The cap is counted when one
 * is added, so data from before it can pass it; this bound is what
 * keeps the aggregate under Postgres' 1 MB limit for one tsvector, past which
 * every search fails, not just this answer's.
 */
const VARIANT_TEXT_MAX = 100_000;

interface Row extends Record<string, string> {
	id: string;
	slug: string;
	tier: string;
	published: string;
	question: string;
	answer: string;
	locale: string;
	is_fallback: string;
	matched_on: MatchedOn;
	priority: string;
	score: string;
}

/**
 * The library answers for one questionnaire question, best first: the answer
 * mapped to the framework question, then an exact match on the canonical
 * question, then on a variant, then full-text over question and variants
 * (weight A) and answer (weight B). An answer staff or an agent rejected for
 * this very question is left out, until something later says it fits: an
 * accepted or edited outcome from staff or an agent, or a phrasing staff add
 * (the latest word wins, so a rejection is never a life sentence). A buyer
 * agent's outcome is not read here at all. Ties go to the answer needing less
 * attention; the state is shown, never used to decide.
 *
 * One statement; the question reaches SQL only as bound parameters. Each
 * answer is one row (its translation is the one `translationOf` picks, its
 * variants aggregated), so there is nothing to deduplicate. `db.execute` does
 * not apply postgres-js's type parsers, so every column is read as text.
 */
export async function searchLibrary(
	db: Db,
	input: {
		question: string;
		locale: string;
		defaultLocale: string;
		framework?: { framework: Framework; ref: string };
		limit: number;
		publishedOnly: boolean;
	}
): Promise<LibraryCandidate[]> {
	// Control characters as spaces: Postgres refuses a NUL in a text parameter.
	const question = input.question.replace(/[\p{Cc}\s]+/gu, ' ').trim();
	const exact = normalizeQuestion(question);
	const stemming = STEMMING[input.locale];

	// The question as `indexable` leaves it, so one pasted blob cannot have
	// Postgres refuse a word with a NOTICE.
	const text = indexable(sql`${question}::text`);
	const simple = sql`'simple'::regconfig`;
	const stemmed = stemming ? sql`${stemming}::regconfig` : null;

	const weighted = (config: SQL) => sql`
		setweight(to_tsvector(${config}, ${indexable(sql`t.question || ' ' || coalesce(variants.text, '')`)}), 'A')
		|| setweight(to_tsvector(${config}, ${indexable(sql`t.answer`)}), 'B')`;
	const vector = stemmed ? sql`${weighted(simple)} || ${weighted(stemmed)}` : weighted(simple);

	const stemmedWords = stemmed ? anyWord(stemmed, text) : sql`NULL::tsquery`;

	// Upper case, as the mapping stores it: EKM-01 and ekm-01 are one question.
	const byFramework = input.framework
		? sql`EXISTS (SELECT 1 FROM ${answerFrameworkRef}
			WHERE ${answerFrameworkRef.answerId} = ${answer.id}
				AND ${answerFrameworkRef.framework} = ${input.framework.framework}
				AND ${answerFrameworkRef.ref} = ${input.framework.ref.toUpperCase()})`
		: sql`false`;
	// A question of punctuation alone normalises to nothing, and nothing is no
	// question to match exactly.
	const byQuestion = exact
		? sql`EXISTS (SELECT 1 FROM ${answerTranslation} c
			WHERE c.answer_id = ${answer.id} AND c.locale = ${input.locale}
				AND ${normalized(sql`c.question`)} = ${exact})`
		: sql`false`;
	const byVariant = exact
		? sql`EXISTS (SELECT 1 FROM ${answerVariant}
			WHERE ${answerVariant.answerId} = ${answer.id} AND ${answerVariant.locale} = ${input.locale}
				AND ${answerVariant.normalized} = ${exact})`
		: sql`false`;
	const published = input.publishedOnly ? sql`AND ${answer.published}` : sql``;

	// The translation is the requested locale's, else the default's. A framework
	// mapping is the one match that does not depend on the answer's words, so
	// that match alone also falls back to any translation (`isFallback` says so)
	// rather than leaving a mapped answer out for want of a locale.
	// `rank()` gives tied rows one place, so every row tied with the last one
	// kept is returned and the attention tiebreak below can choose among them.
	// The left join on `q` evaluates no @@ when the question had no word.
	const rows = (await db.execute(sql`
		WITH q AS (
			SELECT tsq FROM (
				SELECT CASE WHEN s IS NULL THEN l WHEN l IS NULL THEN s ELSE s || l END AS tsq
				FROM (SELECT ${anyWord(simple, text)} AS s, ${stemmedWords} AS l) parts
			) typed
			WHERE tsq IS NOT NULL AND numnode(tsq) > 0
		),
		hits AS (
			SELECT ${answer.id}::text AS id, ${answer.slug} AS slug, ${answer.tier} AS tier,
				${answer.published}::text AS published, t.question AS question, t.answer AS answer,
				t.locale AS locale, (t.locale <> ${input.locale})::text AS is_fallback,
				CASE WHEN m.by_framework THEN 'framework' WHEN m.by_question THEN 'question'
					WHEN m.by_variant THEN 'variant' ELSE 'text' END AS matched_on,
				CASE WHEN m.by_framework THEN 1 WHEN m.by_question THEN 2 WHEN m.by_variant THEN 3 ELSE 4 END
					AS priority,
				coalesce(ts_rank_cd(v.vec, q.tsq), 0) AS score
			FROM ${answer}
			CROSS JOIN LATERAL (
				SELECT ${byFramework} AS by_framework, ${byQuestion} AS by_question, ${byVariant} AS by_variant
			) m
			CROSS JOIN LATERAL (
				SELECT * FROM ${answerTranslation}
				WHERE ${answerTranslation.answerId} = ${answer.id}
					AND (${answerTranslation.locale} IN (${input.locale}, ${input.defaultLocale}) OR m.by_framework)
				ORDER BY (${answerTranslation.locale} = ${input.locale}) DESC,
					(${answerTranslation.locale} = ${input.defaultLocale}) DESC, ${answerTranslation.locale}
				LIMIT 1
			) t
			CROSS JOIN LATERAL (
				SELECT left(string_agg(${answerVariant.question}, ' ' ORDER BY ${answerVariant.createdAt}, ${answerVariant.id}), ${VARIANT_TEXT_MAX}::int) AS text
				FROM ${answerVariant}
				WHERE ${answerVariant.answerId} = ${answer.id} AND ${answerVariant.locale} = t.locale
			) variants
			CROSS JOIN LATERAL (SELECT ${vector} AS vec) v
			LEFT JOIN q ON v.vec @@ q.tsq
			WHERE (m.by_framework OR m.by_question OR m.by_variant OR q.tsq IS NOT NULL)
				AND NOT EXISTS (SELECT 1 FROM ${answerOutcome} r
					WHERE r.answer_id = ${answer.id}
						AND r.outcome = 'rejected_match'
						AND r.source IN ('staff', 'agent', 'service')
						AND r.locale = ${input.locale}
						AND r.normalized = ${exact}
						AND NOT EXISTS (SELECT 1 FROM ${answerOutcome} later
							WHERE later.answer_id = r.answer_id AND later.locale = r.locale
								AND later.normalized = r.normalized
								AND later.outcome IN ('accepted', 'edited')
								AND later.source IN ('staff', 'agent', 'service')
								AND later.at > r.at)
						AND NOT EXISTS (SELECT 1 FROM ${answerVariant} sv
							WHERE sv.answer_id = r.answer_id AND sv.locale = r.locale
								AND sv.normalized = r.normalized
								AND sv.source = 'staff'
								AND sv.created_at > r.at))
				${published}
		)
		SELECT id, slug, tier, published, question, answer, locale, is_fallback, matched_on,
			priority::text AS priority, score::text AS score
		FROM (SELECT *, rank() OVER (ORDER BY priority, score DESC) AS place FROM hits) ranked
		WHERE place <= ${input.limit}
	`)) as unknown as Row[];

	// A tier this code does not know is dropped rather than cast.
	const known = rows.filter((row) => isAnswerTier(row.tier));
	const states = await answerStates(
		db,
		known.map((row) => row.id),
		input.defaultLocale
	);

	return known
		.flatMap((row) => {
			// An answer deleted between the two statements has no state: it is gone, not an error.
			const state = states.get(row.id);
			return state ? [{ row, score: Number(row.score), state }] : [];
		})
		.sort(
			(a, b) =>
				Number(a.row.priority) - Number(b.row.priority) ||
				b.score - a.score ||
				a.state.attention - b.state.attention ||
				(a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0)
		)
		.slice(0, input.limit)
		.map(({ row, score, state }) => ({
			answerId: row.id,
			slug: row.slug,
			question: row.question,
			answer: row.answer,
			locale: row.locale,
			isFallback: row.is_fallback === 'true',
			tier: row.tier as AnswerTier,
			published: row.published === 'true',
			matchedOn: row.matched_on,
			rank: score,
			state
		}));
}
