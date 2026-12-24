import { error, fail } from '@sveltejs/kit';
import { variantKey } from '#lib/admin/answers.ts';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { showsRestrictedAnswersSetting } from '#lib/server/access/portal-settings.ts';
import { subjectHistory } from '#lib/server/audit/subject-names.ts';
import { dedupeBy } from '#lib/server/collections.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getAnswerForAdmin, type AdminAnswer } from '#lib/server/content/answers.ts';
import { listCertificationsForAdmin } from '#lib/server/content/certifications.ts';
import { listControlsForAdmin } from '#lib/server/content/controls.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { listOwners } from '#lib/server/content/owners.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { toLf } from '#lib/server/http/read-form.ts';
import {
	changedIn,
	formAction,
	landOn,
	removeTranslationAction,
	saveAction,
	numberOrNull,
	textOrNull,
	translationFailure,
	translationsFromForm,
	versionAfter,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	addAnswerVariantOp,
	deleteAnswerOp,
	deleteAnswerTranslationOp,
	deleteAnswerVariantOp,
	markAnswerReviewed,
	setAnswerAutoSend,
	setAnswerFrameworkRefsOp,
	setAnswerReferencesOp,
	setAnswerTranslations,
	updateAnswerOp
} from '#lib/server/ops/content/answers.ts';
import {
	ANSWER_REFERENCES_MAX,
	FRAMEWORK_REFS_MAX,
	sameSet,
	VARIANT_QUESTION_MAX,
	VARIANTS_MAX
} from '#lib/server/ops/content/shared.ts';
import type { OpError } from '#lib/server/ops/errors.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const item = await getAnswerForAdmin(db, params.id, locals.locale);
	if (!item) error(404, 'Answer not found');
	const [categories, controls, documents, certifications, owners, history, showsRestrictedAnswers] =
		await Promise.all([
			listAnswerCategories(db),
			listControlsForAdmin(db),
			listDocumentsForAdmin(db),
			listCertificationsForAdmin(db),
			listOwners(db, item.ownerStaffId, { contributors: true }),
			subjectHistory(db, 'answer', params.id),
			showsRestrictedAnswersSetting.get(db)
		]);
	const { baseUrl, defaultLocale } = getConfig();
	const name = (names: Record<string, string>, slug: string) =>
		nameOf(names, locals.locale, defaultLocale) ?? slug;
	const portalPath = `${localizePath('/faq', locals.locale)}#question-${item.slug}`;
	return {
		answer: item,
		showsRestrictedAnswers,
		categories,
		owners,
		variantQuestionMax: VARIANT_QUESTION_MAX,
		variantsMax: VARIANTS_MAX,
		referencesMax: ANSWER_REFERENCES_MAX,
		frameworkRefsMax: FRAMEWORK_REFS_MAX,
		referenceChoices: [
			...controls.map((row) => ({
				kind: 'control' as const,
				id: row.id,
				title: name(row.titles, row.slug)
			})),
			...documents.map((row) => ({
				kind: 'document' as const,
				id: row.id,
				title: name(row.titles, row.slug)
			})),
			...certifications.map((row) => ({
				kind: 'certification' as const,
				id: row.id,
				title: row.framework || row.slug
			}))
		],
		history,
		portalPath,
		address: new URL(portalPath, baseUrl).href,
		breadcrumb: name(namesFrom(item.translations, 'question'), item.slug)
	};
};

const referencesFrom = (form: FormData) =>
	(form.has('_reference_noscript')
		? form.getAll('reference_noscript')
		: form.getAll('reference')
	).map((value) => {
		const [kind, ...id] = String(value).split(':');
		return { kind: kind ?? '', targetId: id.join(':') };
	});

function frameworkRefsFrom(form: FormData) {
	const frameworks = form.getAll('framework');
	return form
		.getAll('ref')
		.map((ref, index) => ({ framework: String(frameworks[index] ?? ''), ref: String(ref).trim() }))
		.filter((item) => item.ref !== '');
}

/**
 * Removes only what the page named: a phrasing an agent added since it loaded stays. One that is
 * listed already is not added again: a page edited during a save still posts what that save wrote.
 */
function variantsFrom(form: FormData, saved: AdminAnswer['variants']) {
	const named = new Set(form.getAll('variant_remove'));
	const removed = saved.filter((variant) => named.has(variantKey(variant)));
	const left = new Set(saved.filter((variant) => !removed.includes(variant)).map(variantKey));
	const locales = form.getAll('variantLocale');
	const added = form
		.getAll('variantQuestion')
		.map((question, index) => ({
			locale: String(locales[index] ?? ''),
			question: String(question).trim()
		}))
		.filter((item) => item.question !== '' && !left.has(variantKey(item)));
	return { removed, added: dedupeBy(added, variantKey) };
}

const TEXT_FIELDS = ['question', 'answer'] as const;

const fieldIn =
	(...fields: string[]) =>
	(name: string) =>
		fields.includes(name.split('.')[0]!);

/** Without a language, `question` and `locale` come from `answers.add_variant`. */
function saveFailure(cause: OpError) {
	const ofVariant =
		cause.code === 'invalid' &&
		(cause.field === 'locale' || (cause.field === 'question' && cause.locale === undefined));
	return ofVariant
		? fail<AdminActionFailure>(400, { field: 'variantQuestion' })
		: translationFailure(cause);
}

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deleteAnswerTranslationOp),

	// Without JavaScript every part is posted, so each is also compared with what is stored: no event
	// for an untouched part.
	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = changedIn(form);
			const current = await getAnswerForAdmin(getDb(), id);
			if (!current) error(404, 'Answer not found');
			const steps: SaveStep[] = [];
			const step = (op: SaveStep['op'], input: Record<string, unknown>) =>
				steps.push({
					op,
					input: (previous) => ({ id, expectedUpdatedAt: versionAfter(previous, form), ...input })
				});

			const meta = {
				slug: form.get('slug'),
				categoryId: form.get('categoryId'),
				tier: form.get('tier'),
				ownerStaffId: textOrNull(form.get('ownerStaffId')),
				reviewIntervalDays: numberOrNull(form.get('reviewIntervalDays'))
			};
			const metaFields = Object.keys(meta) as (keyof typeof meta)[];
			if (
				changed(fieldIn(...metaFields)) &&
				metaFields.some((field) => meta[field] !== current[field])
			) {
				step(updateAnswerOp, { ...meta, published: current.published });
			}

			const translations = translationsFromForm(form, getConfig().locales, TEXT_FIELDS);
			const stored = new Map(current.translations.map((item) => [item.locale, item]));
			const textsDiffer = Object.entries(translations).some(([locale, fields]) =>
				TEXT_FIELDS.some(
					(field) => (fields[field] ?? '') !== toLf(stored.get(locale)?.[field] ?? '')
				)
			);
			if (changed(fieldIn(...TEXT_FIELDS)) && textsDiffer) {
				step(setAnswerTranslations, { translations });
			}

			const references = referencesFrom(form);
			const target = (item: { kind: string; targetId: string }) => `${item.kind}:${item.targetId}`;
			if (
				changed(fieldIn('reference')) &&
				!sameSet(references.map(target), current.references.map(target))
			) {
				step(setAnswerReferencesOp, { references });
			}

			const refs = frameworkRefsFrom(form);
			const mapping = (item: { framework: string; ref: string }) =>
				`${item.framework}:${item.ref.toUpperCase()}`;
			if (
				changed(fieldIn('framework', 'ref')) &&
				!sameSet(refs.map(mapping), current.frameworkRefs.map(mapping))
			) {
				step(setAnswerFrameworkRefsOp, { refs });
			}

			// No version check, on purpose: an agent's recorded outcome adds a phrasing, and moving the
			// version for that would make every open editor stale.
			if (changed(fieldIn('variant_remove', 'variantLocale', 'variantQuestion'))) {
				const variants = variantsFrom(form, current.variants);
				// Removed first, or a phrasing removed and added again is refused as a duplicate.
				for (const { id: variantId } of variants.removed) {
					steps.push({ op: deleteAnswerVariantOp, input: () => ({ id, variantId }) });
				}
				for (const item of variants.added) {
					steps.push({ op: addAnswerVariantOp, input: () => ({ id, ...item }) });
				}
			}
			return steps;
		},
		onFailure: saveFailure,
		fallbackField: 'question'
	}),

	setPublished: formAction(updateAnswerOp, {
		read: async (form, event) => {
			const current = await getAnswerForAdmin(getDb(), event.params.id!);
			if (!current) error(404, 'Answer not found');
			return {
				id: current.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: current.slug,
				categoryId: current.categoryId,
				published: form.get('published') === 'true',
				tier: current.tier,
				ownerStaffId: current.ownerStaffId,
				reviewIntervalDays: current.reviewIntervalDays
			};
		},
		fallbackField: 'published'
	}),

	markReviewed: formAction(markAnswerReviewed, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt')
		}),
		fallbackField: 'reviewed'
	}),

	setAutoSend: formAction(setAnswerAutoSend, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			approved: form.get('approved') === 'true'
		}),
		fallbackField: 'approved'
	}),

	remove: formAction(deleteAnswerOp, {
		read: (_form, event) => ({ id: event.params.id }),
		...landOn('/admin/faq'),
		fallbackField: 'slug'
	})
};
