import { error, redirect } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getAnswerForAdmin, listAnswerOwners } from '#lib/server/content/answers.ts';
import { listCertificationsForAdmin } from '#lib/server/content/certifications.ts';
import { listControlsForAdmin } from '#lib/server/content/controls.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	addAnswerVariantOp,
	deleteAnswerOp,
	deleteAnswerVariantOp,
	markAnswerReviewed,
	setAnswerAutoSend,
	setAnswerFrameworkRefsOp,
	setAnswerReferencesOp,
	setAnswerTranslations,
	updateAnswerOp
} from '#lib/server/ops/content/answers.ts';
import { VARIANT_QUESTION_MAX } from '#lib/server/ops/content/shared.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const item = await getAnswerForAdmin(db, params.id, locals.locale);
	if (!item) error(404, 'Answer not found');
	const [categories, controls, documents, certifications, owners] = await Promise.all([
		listAnswerCategories(db),
		listControlsForAdmin(db),
		listDocumentsForAdmin(db),
		listCertificationsForAdmin(db),
		listAnswerOwners(db, item.ownerStaffId)
	]);
	return {
		answer: item,
		categories,
		owners,
		variantQuestionMax: VARIANT_QUESTION_MAX,
		referenceChoices: {
			control: controls.map((row) => ({ id: row.id, names: row.titles, slug: row.slug })),
			document: documents.map((row) => ({ id: row.id, names: row.titles, slug: row.slug })),
			certification: certifications.map((row) => ({
				id: row.id,
				names: { [locals.locale]: row.framework },
				slug: row.slug
			}))
		},
		breadcrumb:
			nameOf(namesFrom(item.translations, 'question'), locals.locale, getConfig().defaultLocale) ??
			item.slug
	};
};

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

	addVariant: formAction(addAnswerVariantOp, {
		read: (form, event) => ({
			id: event.params.id,
			locale: form.get('locale'),
			question: form.get('question')
		}),
		fallbackField: 'question'
	}),

	deleteVariant: formAction(deleteAnswerVariantOp, {
		read: (form, event) => ({ id: event.params.id, variantId: form.get('variantId') }),
		fallbackField: 'question'
	}),

	saveReferences: formAction(setAnswerReferencesOp, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			references: form.getAll('reference').map((value) => {
				const [kind, ...id] = String(value).split(':');
				return { kind, targetId: id.join(':') };
			})
		}),
		fallbackField: 'references'
	}),

	saveFrameworkRefs: formAction(setAnswerFrameworkRefsOp, {
		read: (form, event) => {
			const frameworks = form.getAll('framework');
			return {
				id: event.params.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				refs: form
					.getAll('ref')
					.map((ref, index) => ({ framework: frameworks[index], ref: String(ref).trim() }))
					.filter((item) => item.ref !== '')
			};
		},
		fallbackField: 'refs'
	}),

	remove: formAction(deleteAnswerOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) => redirect(303, localizePath('/admin/faq', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/faq', event.locals.locale)),
		fallbackField: 'slug'
	})
};
