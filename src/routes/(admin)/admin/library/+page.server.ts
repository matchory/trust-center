import { nameOf } from '#lib/admin/names.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getConfig } from '#lib/server/config/index.ts';
import type { Db } from '#lib/server/db/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { listAnswers, searchAnswersOp } from '#lib/server/ops/content/answers.ts';
import { runOperation } from '#lib/server/ops/run.ts';
import { error } from '@sveltejs/kit';
import { inArray } from 'drizzle-orm';
import { answer } from '#lib/server/db/schema/index.ts';
import type { z } from 'zod';
import { OpError } from '#lib/server/ops/errors.ts';
import type { PageServerLoad } from './$types';

const SEARCH_LIMIT = 20;

type Listed = z.infer<typeof listAnswers.output>;
type Candidates = z.infer<typeof searchAnswersOp.output>;

async function categoryIds(db: Db, ids: string[]): Promise<[string, string][]> {
	if (ids.length === 0) return [];
	const found = await db
		.select({ id: answer.id, categoryId: answer.categoryId })
		.from(answer)
		.where(inArray(answer.id, ids));
	return found.map((row) => [row.id, row.categoryId]);
}

// Reads through the operations, not the data functions: their role check is what lets a contributor in.
export const load: PageServerLoad = async ({ url, locals }) => {
	const db = getDb();
	const { defaultLocale } = getConfig();
	const actor = {
		kind: 'staff' as const,
		staffId: locals.staff!.id,
		via: { kind: 'console' as const }
	};
	const opts = { db, locale: locals.locale };
	const q = url.searchParams.get('q')?.trim() ?? '';

	const [listed, categories, candidates] = await Promise.all([
		q ? null : (runOperation(listAnswers, actor, {}, opts) as Promise<Listed>),
		listAnswerCategories(db),
		q
			? (runOperation(
					searchAnswersOp,
					actor,
					{ question: q, locale: locals.locale, limit: SEARCH_LIMIT, publishedOnly: false },
					opts
				) as Promise<Candidates>)
			: null
	]).catch((cause) => {
		if (cause instanceof OpError && cause.code === 'invalid') error(400, 'Invalid search.');
		throw cause;
	});

	const rows = candidates
		? candidates.map((row) => ({
				id: row.answerId,
				question: row.question || row.slug,
				answer: row.answer,
				tier: row.tier,
				published: row.published
			}))
		: listed!.map((row) => {
				const text =
					row.translations.find((entry) => entry.locale === locals.locale) ??
					row.translations.find((entry) => entry.locale === defaultLocale) ??
					row.translations[0];
				return {
					id: row.id,
					question: text?.question || row.slug,
					answer: text?.answer ?? '',
					tier: row.tier,
					published: row.published
				};
			});

	const categoryOf = new Map(
		listed
			? listed.map((row) => [row.id, row.categoryId])
			: await categoryIds(
					db,
					rows.map((row) => row.id)
				)
	);
	const categoryNames = new Map(
		categories.map((category) => [
			category.id,
			nameOf(category.names, locals.locale, defaultLocale) ?? category.slug
		])
	);
	const answers = rows.map((row) => {
		const id = categoryOf.get(row.id);
		return { ...row, category: (id && categoryNames.get(id)) ?? '' };
	});

	return { q, searched: candidates !== null, answers };
};
