import { nameOf } from '#lib/admin/names.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { listAnswers, searchAnswersOp } from '#lib/server/ops/content/answers.ts';
import { runOperation } from '#lib/server/ops/run.ts';
import { error } from '@sveltejs/kit';
import type { z } from 'zod';
import { OpError } from '#lib/server/ops/errors.ts';
import type { PageServerLoad } from './$types';

/** `answers.search`'s ceiling: the page asks for as many as the operation gives. */
const SEARCH_LIMIT = 20;

type Listed = z.infer<typeof listAnswers.output>;
type Candidates = z.infer<typeof searchAnswersOp.output>;

/**
 * The answer library, read only, for whoever is signed in (spec: contributor
 * role, M2.1). A contributor's landing; an admin or an approver following a
 * link is not refused, they are only not offered it.
 *
 * Unlike every other console load, this one reads through the operations
 * rather than the data functions: the operation's role check is the
 * contributor's permission to read the library, so what the page shows cannot
 * drift from what their agent may read through the same operation.
 */
export const load: PageServerLoad = async ({ url, locals }) => {
	const db = getDb();
	const { defaultLocale } = getConfig();
	const actor = { staffId: locals.staff!.id, via: { kind: 'console' as const } };
	const opts = { db, locale: locals.locale };
	const q = url.searchParams.get('q')?.trim() ?? '';

	// The list too when searching: a candidate carries no category, and the
	// list is the same operation's read of the same rows.
	const [listed, categories, candidates] = await Promise.all([
		runOperation(listAnswers, actor, {}, opts) as Promise<Listed>,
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
		// A query past the operation's length limit is the one input a person can
		// type that it refuses; that is a bad request, not a server failure.
		if (cause instanceof OpError && cause.code === 'invalid') error(400, 'Invalid search.');
		throw cause;
	});

	const categoryNames = new Map(
		categories.map((category) => [
			category.id,
			nameOf(category.names, locals.locale, defaultLocale) ?? category.slug
		])
	);
	const categoryOf = new Map(listed.map((row) => [row.id, row.categoryId]));
	const category = (answerId: string) => {
		const id = categoryOf.get(answerId);
		return (id && categoryNames.get(id)) ?? '';
	};

	const answers = candidates
		? candidates.map((row) => ({
				id: row.answerId,
				question: row.question || row.slug,
				answer: row.answer,
				tier: row.tier,
				published: row.published,
				category: category(row.answerId)
			}))
		: listed.map((row) => {
				const text =
					row.translations.find((entry) => entry.locale === locals.locale) ??
					row.translations.find((entry) => entry.locale === defaultLocale) ??
					row.translations[0];
				return {
					id: row.id,
					question: text?.question || row.slug,
					answer: text?.answer ?? '',
					tier: row.tier,
					published: row.published,
					category: category(row.id)
				};
			});

	return { q, searched: candidates !== null, answers };
};
