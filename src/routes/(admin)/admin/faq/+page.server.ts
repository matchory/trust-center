import { answerContentState } from '#lib/admin/answers.ts';
import { nameOf } from '#lib/admin/names.ts';
import { parseContentSegment } from '#lib/admin-types.ts';
import { readableIn } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { listAnswersForAdmin } from '#lib/server/content/answers.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, reorderOptions } from '#lib/server/ops/adapters/form.ts';
import { reorderAnswersOp } from '#lib/server/ops/content/answers.ts';
import { ORDER_LIST_MAX } from '#lib/server/ops/content/shared.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const db = getDb();
	const [answers, categories] = await Promise.all([
		listAnswersForAdmin(db, new Date(), locals.locale),
		listAnswerCategories(db)
	]);
	const { locales, defaultLocale } = getConfig();

	return {
		orderMax: ORDER_LIST_MAX,
		segment: parseContentSegment(url.searchParams.get('segment')),
		categories: categories.map((category) => {
			const named = Object.keys(category.names).length > 0;
			return {
				id: category.id,
				name: nameOf(category.names, locals.locale, defaultLocale) ?? category.slug,
				answers: answers
					.filter((item) => item.categoryId === category.id)
					.map((item) => ({
						id: item.id,
						slug: item.slug,
						questions: item.questions,
						tier: item.tier,
						published: item.published,
						reviewedAt: item.reviewedAt,
						freshness: item.state.freshness,
						changedSinceReview: item.state.changedSinceReview,
						contentState: answerContentState({
							published: item.published,
							tier: item.tier,
							shownIn: readableIn(Object.keys(item.questions), locales, defaultLocale),
							categoryNamed: named
						})
					}))
			};
		})
	};
};

export const actions: Actions = {
	reorder: formAction(reorderAnswersOp, reorderOptions('categoryId'))
};
