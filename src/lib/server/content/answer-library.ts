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
	locale: string;
	isFallback: boolean;
	tier: AnswerTier;
	published: boolean;
	matchedOn: MatchedOn;
	rank: number;
	state: AnswerState;
}

const STEMMING: Partial<Record<string, string>> = { de: 'german', en: 'english' };

/** `normalizeQuestion` in SQL; the two must agree. */
const normalized = (text: SQL) =>
	sql`regexp_replace(btrim(regexp_replace(lower(normalize(${text}, NFKC)), '\\s+', ' ', 'g')), '[?!.:;\\s]+$', '')`;

/** `plainto_tsquery` raises a NOTICE on text with no lexeme, hence the CASE around it. */
function anyWord(config: SQL, text: SQL): SQL {
	return sql`CASE WHEN length(to_tsvector(${config}, ${text})) > 0
		THEN replace(plainto_tsquery(${config}, ${text})::text, '&', '|')::tsquery END`;
}

/** Keeps the aggregate under Postgres' 1 MB tsvector limit, past which every search fails. */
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
	// Control characters too: Postgres refuses a NUL in a text parameter.
	const question = input.question.replace(/[\p{Cc}\s]+/gu, ' ').trim();
	const exact = normalizeQuestion(question);
	const stemming = STEMMING[input.locale];

	const text = indexable(sql`${question}::text`);
	const simple = sql`'simple'::regconfig`;
	const stemmed = stemming ? sql`${stemming}::regconfig` : null;

	const weighted = (config: SQL) => sql`
		setweight(to_tsvector(${config}, ${indexable(sql`t.question || ' ' || coalesce(variants.text, '')`)}), 'A')
		|| setweight(to_tsvector(${config}, ${indexable(sql`t.answer`)}), 'B')`;
	const vector = stemmed ? sql`${weighted(simple)} || ${weighted(stemmed)}` : weighted(simple);

	const stemmedWords = stemmed ? anyWord(stemmed, text) : sql`NULL::tsquery`;

	const byFramework = input.framework
		? sql`EXISTS (SELECT 1 FROM ${answerFrameworkRef}
			WHERE ${answerFrameworkRef.answerId} = ${answer.id}
				AND ${answerFrameworkRef.framework} = ${input.framework.framework}
				AND ${answerFrameworkRef.ref} = ${input.framework.ref.toUpperCase()})`
		: sql`false`;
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

	// Only a framework match falls back to any translation. `rank()` keeps every row tied with the last
	// one, so the attention tiebreak below can choose among them.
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

	const known = rows.filter((row) => isAnswerTier(row.tier));
	const states = await answerStates(
		db,
		known.map((row) => row.id),
		input.defaultLocale
	);

	return known
		.flatMap((row) => {
			// An answer deleted between the two statements has no state.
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
