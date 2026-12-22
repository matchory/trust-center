import { answerContentState, answerShownIn } from '#lib/admin/answers.ts';
import { nameOf } from '#lib/admin/names.ts';
import { parseContentSegment } from '#lib/admin-types.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { listAnswersForAdmin } from '#lib/server/content/answers.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, expectedOrderFrom, staleOrder } from '#lib/server/ops/adapters/form.ts';
import { reorderAnswersOp } from '#lib/server/ops/content/answers.ts';
import type { Actions, PageServerLoad } from './$types';

// One section per category, in the categories' order, each with its answers in
// theirs: the order `answers.reorder` writes is the order shown, so what a
// person drags is what the FAQ page lists.
export const load: PageServerLoad = async ({ locals, url }) => {
	const db = getDb();
	const [answers, categories] = await Promise.all([
		listAnswersForAdmin(db, new Date(), locals.locale),
		listAnswerCategories(db)
	]);
	const { locales, defaultLocale } = getConfig();

	return {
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
							shownIn: answerShownIn(Object.keys(item.questions), locales, defaultLocale),
							categoryNamed: named
						})
					}))
			};
		})
	};
};

export const actions: Actions = {
	// The console posts the order it shows and the order it loaded
	// (`expectedOrder`): a move somebody else made since is refused as stale
	// rather than overwritten, and a row added or deleted since makes the ids
	// disagree with the list, which the operation refuses as a precondition.
	reorder: formAction(reorderAnswersOp, {
		read: (form) => ({
			categoryId: form.get('categoryId'),
			ids: form.getAll('id').map(String),
			expectedOrder: expectedOrderFrom(form)
		}),
		onFailure: staleOrder('ids'),
		fallbackField: 'ids'
	})
};
