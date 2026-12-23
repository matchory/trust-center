import { error } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath, readableIn } from '#lib/i18n/locale.ts';
import { subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getPostureForAdmin, listPostureForAdmin } from '#lib/server/content/posture.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	changedIn,
	formAction,
	landOn,
	removeTranslationAction,
	saveAction,
	textOrNull,
	translationFailure,
	translationsFromForm,
	versionAfter,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	deletePostureOp,
	deletePostureTranslationOp,
	setPostureTranslations,
	updatePostureOp
} from '#lib/server/ops/content/posture.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const [statements, documents, history] = await Promise.all([
		listPostureForAdmin(db),
		listDocumentsForAdmin(db),
		subjectHistory(db, 'posture_statement', params.id)
	]);
	const item = statements.find((row) => row.id === params.id);
	if (!item) error(404, 'Statement not found');

	const { baseUrl, locales, defaultLocale } = getConfig();
	const portalPath = `${localizePath('/', locals.locale)}#posture-${item.slug}`;
	const shownIn = readableIn(
		item.translations.map((translation) => translation.locale),
		locales,
		defaultLocale
	);
	return {
		statement: item,
		breadcrumb:
			nameOf(namesFrom(item.translations, 'label'), locals.locale, defaultLocale) ?? item.slug,
		documents,
		shownOthers: statements.filter((row) => row.published && row.id !== item.id).length,
		history,
		portalHref: item.published && shownIn.includes(locals.locale) ? portalPath : null,
		address: new URL(portalPath, baseUrl).href
	};
};

const isMeta = (name: string) =>
	['slug', 'status', 'linkKind', 'linkDocumentId', 'linkSection', 'linkUrl'].includes(name);

/** Blanked, not passed on: the operation refuses a link field the kind does not name. */
function linkFrom(form: FormData) {
	const kind = form.get('linkKind') ?? 'none';
	return {
		linkKind: kind,
		linkDocumentId: kind === 'document' ? textOrNull(form.get('linkDocumentId')) : null,
		linkSection: kind === 'section' ? textOrNull(form.get('linkSection')) : null,
		linkUrl: kind === 'url' ? textOrNull(form.get('linkUrl')) : null
	};
}

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deletePostureTranslationOp),

	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = changedIn(form);
			const steps: SaveStep[] = [];

			if (changed(isMeta)) {
				const current = await getPostureForAdmin(getDb(), id);
				steps.push({
					op: updatePostureOp,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug'),
						status: form.get('status') ?? 'none',
						...linkFrom(form),
						published: current?.published ?? false
					})
				});
			}

			if (changed((name) => !isMeta(name))) {
				steps.push({
					op: setPostureTranslations,
					input: (previous) => ({
						id,
						expectedUpdatedAt: versionAfter(previous, form),
						translations: translationsFromForm(form, getConfig().locales, ['label', 'statement'])
					})
				});
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'slug'
	}),

	setPublished: formAction(updatePostureOp, {
		read: async (form, event) => {
			const current = await getPostureForAdmin(getDb(), event.params.id!);
			if (!current) error(404, 'Statement not found');
			// Deleting a document leaves the kind of the links to it, which the operation refuses.
			const linkGone = current.linkKind === 'document' && current.linkDocumentId === null;
			return {
				id: current.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: current.slug,
				status: current.status,
				linkKind: linkGone ? 'none' : current.linkKind,
				linkDocumentId: current.linkDocumentId,
				linkSection: current.linkSection,
				linkUrl: current.linkUrl,
				published: form.get('published') === 'true'
			};
		},
		fallbackField: 'published'
	}),

	remove: formAction(deletePostureOp, {
		read: (_form, event) => ({ id: event.params.id }),
		...landOn('/admin/posture'),
		fallbackField: 'slug'
	})
};
