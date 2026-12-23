import { error } from '@sveltejs/kit';
import { controlReadableIn } from '#lib/admin/controls.ts';
import { nameOf } from '#lib/admin/names.ts';
import { isShownControlStatus } from '#lib/content-types.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getControlForAdmin, listControlGroups } from '#lib/server/content/controls.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	changedIn,
	formAction,
	landOn,
	removeTranslationAction,
	saveAction,
	translationFailure,
	translationsFromForm,
	versionAfter,
	type SaveStep
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteControlOp,
	deleteControlTranslationOp,
	setControlTranslations,
	updateControlOp
} from '#lib/server/ops/content/controls.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const item = await getControlForAdmin(db, params.id);
	if (!item) error(404, 'Control not found');

	const { baseUrl, defaultLocale, locales } = getConfig();
	const [groups, documents, history] = await Promise.all([
		listControlGroups(db),
		listDocumentsForAdmin(db),
		subjectHistory(db, 'control', params.id)
	]);
	const group = groups.find(({ id }) => id === item.groupId)!;
	const readableIn = controlReadableIn(
		Object.keys(item.titles),
		Object.keys(group.names),
		locales,
		defaultLocale
	);
	const portalPath = (locale: string) =>
		`${localizePath('/controls', locale)}#control-${item.slug}`;
	const shownIn = item.published && isShownControlStatus(item.status) ? readableIn : [];
	const linkLocale = shownIn.includes(locals.locale) ? locals.locale : shownIn[0];
	return {
		control: item,
		breadcrumb: nameOf(item.titles, locals.locale, defaultLocale) ?? item.slug,
		group,
		groups,
		documents,
		history,
		readableIn,
		portalHref: linkLocale ? portalPath(linkLocale) : null,
		address: new URL(portalPath(locals.locale), baseUrl).href
	};
};

/** Never both: the hidden inputs are in the server's HTML too and would keep a deselected one. */
const evidenceFrom = (form: FormData) =>
	(form.has('_evidence_noscript') ? form.getAll('evidence_noscript') : form.getAll('evidence')).map(
		String
	);

const isMeta = (name: string) => ['slug', 'groupId', 'status', 'evidence'].includes(name);

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deleteControlTranslationOp),

	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = changedIn(form);
			const steps: SaveStep[] = [];

			if (changed(isMeta)) {
				const current = await getControlForAdmin(getDb(), id);
				steps.push({
					op: updateControlOp,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug'),
						groupId: form.get('groupId'),
						status: form.get('status'),
						published: current?.published ?? false,
						evidence: evidenceFrom(form)
					})
				});
			}

			if (changed((name) => !isMeta(name))) {
				steps.push({
					op: setControlTranslations,
					input: (previous) => ({
						id,
						expectedUpdatedAt: versionAfter(previous, form),
						translations: translationsFromForm(form, getConfig().locales, ['title', 'description'])
					})
				});
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'title'
	}),

	setPublished: formAction(updateControlOp, {
		read: async (form, event) => {
			const current = await getControlForAdmin(getDb(), event.params.id!);
			if (!current) error(404, 'Control not found');
			return {
				id: current.id,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				slug: current.slug,
				groupId: current.groupId,
				status: current.status,
				published: form.get('published') === 'true',
				evidence: current.evidenceDocumentIds
			};
		},
		fallbackField: 'published'
	}),

	remove: formAction(deleteControlOp, {
		read: (_form, event) => ({ id: event.params.id }),
		...landOn('/admin/controls'),
		fallbackField: 'slug'
	})
};
