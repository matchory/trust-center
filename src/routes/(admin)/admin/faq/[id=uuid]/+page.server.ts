import { error, redirect } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getAnswerForAdmin, listAnswerOwners } from '#lib/server/content/answers.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	deleteAnswerOp,
	markAnswerReviewed,
	setAnswerAutoSend,
	setAnswerTranslations,
	updateAnswerOp
} from '#lib/server/ops/content/answers.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const [item, categories] = await Promise.all([
		getAnswerForAdmin(db, params.id),
		listAnswerCategories(db)
	]);
	if (!item) error(404, 'Answer not found');
	const owners = await listAnswerOwners(db, item.ownerStaffId);
	return {
		answer: item,
		categories,
		owners,
		breadcrumb:
			nameOf(namesFrom(item.translations, 'question'), locals.locale, getConfig().defaultLocale) ??
			item.slug
	};
};

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	saveMeta: formAction(updateAnswerOp, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			slug: form.get('slug'),
			categoryId: form.get('categoryId'),
			published: form.get('published') === 'on',
			tier: form.get('tier'),
			position: Number(form.get('position') ?? 0),
			// An empty field is none: the default owner-less, default-interval state.
			ownerStaffId: form.get('ownerStaffId') || null,
			reviewIntervalDays: form.get('reviewIntervalDays')
				? Number(form.get('reviewIntervalDays'))
				: null
		}),
		fallbackField: 'slug'
	}),

	markReviewed: formAction(markAnswerReviewed, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt')
		}),
		fallbackField: 'expectedUpdatedAt'
	}),

	setAutoSend: formAction(setAnswerAutoSend, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			approved: form.get('approved') === 'true'
		}),
		fallbackField: 'approved'
	}),

	saveTranslations: formAction(setAnswerTranslations, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['question', 'answer'])
		}),
		fallbackField: 'question'
	}),

	// Either way the operator lands on the list.
	remove: formAction(deleteAnswerOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) => redirect(303, localizePath('/admin/faq', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/faq', event.locals.locale)),
		fallbackField: 'slug'
	})
};
