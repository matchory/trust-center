import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { listAnswersForAdmin } from '#lib/server/content/answers.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const db = getDb();
	const [answers, categories] = await Promise.all([
		listAnswersForAdmin(db),
		listAnswerCategories(db)
	]);
	return { answers, categories };
};
