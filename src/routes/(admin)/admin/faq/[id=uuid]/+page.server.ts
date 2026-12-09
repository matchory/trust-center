import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { ANSWER_VISIBILITIES } from '#lib/content-types.ts';
import { removeAction, saveMetaAction, saveTranslationsAction } from '#lib/server/admin/actions.ts';
import {
	deleteAnswer,
	getAnswerForAdmin,
	setAnswerTranslation,
	updateAnswer
} from '#lib/server/content/answers.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { slugField } from '#lib/server/slug.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	const item = await getAnswerForAdmin(getDb(), params.id);
	if (!item) error(404, 'Answer not found');
	return { answer: item, breadcrumb: item.slug };
};

export const actions: Actions = {
	saveMeta: saveMetaAction({
		type: 'answer',
		schema: z.object({
			slug: slugField,
			category: z.string().trim().min(1),
			visibility: z.enum(ANSWER_VISIBILITIES),
			position: z.coerce.number().int()
		}),
		read: (form) => ({
			slug: form.get('slug'),
			category: form.get('category'),
			visibility: form.get('visibility'),
			position: form.get('position') ?? 0
		}),
		update: (db, id, data) => updateAnswer(db, id, data),
		isPublished: (data) => data.visibility === 'public',
		fallbackField: 'slug'
	}),

	saveTranslations: saveTranslationsAction({
		touch: (db, id) => updateAnswer(db, id, {}),
		type: 'answer',
		required: ['question', 'answer'],
		set: (db, id, locale, values) =>
			setAnswerTranslation(db, id, locale, {
				question: values.question!,
				answer: values.answer!
			})
	}),

	remove: removeAction({
		type: 'answer',
		remove: deleteAnswer,
		redirectTo: '/admin/faq'
	})
};
