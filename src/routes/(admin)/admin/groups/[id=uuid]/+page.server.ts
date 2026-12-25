import { error, fail } from '@sveltejs/kit';
import { nameOf } from '#lib/admin/names.ts';
import { existingDocumentIds, getGroup, groupGrantCounts } from '#lib/server/access/groups.ts';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { deletedDocumentNames, subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import {
	changeAccessGroupDocuments,
	deleteAccessGroup,
	deleteAccessGroupTranslation,
	setAccessGroupTranslations,
	updateAccessGroup
} from '#lib/server/ops/access/groups.ts';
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
import { orderListField } from '#lib/server/ops/content/shared.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const group = await getGroup(db, params.id);
	if (!group) error(404, 'Group not found');
	const { locales, defaultLocale } = getConfig();
	const [templates, documents, grants, history] = await Promise.all([
		listTemplates(db, locales),
		listDocumentsForAdmin(db),
		groupGrantCounts(db, params.id),
		subjectHistory(db, 'access_group', params.id)
	]);
	const name = nameOf(group.names, locals.locale, defaultLocale) ?? group.slug;
	return {
		group,
		name,
		templates,
		documents: documents.map((doc) => ({
			id: doc.id,
			slug: doc.slug,
			tier: doc.tier,
			titles: doc.titles
		})),
		grants,
		history,
		breadcrumb: name
	};
};

const membersFrom = (form: FormData) =>
	(form.has('_members_noscript') ? form.getAll('members_noscript') : form.getAll('members')).map(
		String
	);

/** What was sent and is a document; an id that is none is left for the operation to refuse. */
async function gone(ids: readonly string[]): Promise<string[]> {
	const sent = orderListField.safeParse(ids);
	if (!sent.success) return [];
	const existing = new Set(await existingDocumentIds(getDb(), sent.data));
	return sent.data.filter((id) => !existing.has(id));
}

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deleteAccessGroupTranslation),

	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = changedIn(form);
			const steps: SaveStep[] = [];

			if (changed((name) => !['agreementId', 'members'].includes(name))) {
				steps.push({
					op: setAccessGroupTranslations,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						translations: translationsFromForm(form, getConfig().locales, ['name', 'description'])
					})
				});
			}

			if (changed((name) => name === 'agreementId')) {
				steps.push({
					op: updateAccessGroup,
					input: (previous) => ({
						id,
						expectedUpdatedAt: versionAfter(previous, form),
						agreementId: textOrNull(form.get('agreementId'))
					})
				});
			}

			if (changed((name) => name === 'members')) {
				// Compared with what the choice started from, so a change made in a document's own editor
				// meanwhile stays.
				const loaded = form.getAll('_membersLoaded').map(String);
				const members = membersFrom(form);
				const missing = await gone(members);
				steps.push({
					op: changeAccessGroupDocuments,
					input: (previous) => ({
						id,
						expectedUpdatedAt: versionAfter(previous, form),
						add: members.filter((member) => !loaded.includes(member) && !missing.includes(member)),
						remove: loaded.filter((member) => !members.includes(member))
					})
				});
			}
			return steps;
		},
		answer: async (form) => ({
			gone: [...(await deletedDocumentNames(getDb(), await gone(membersFrom(form)))).values()]
		}),
		onFailure: (cause) => {
			const list = cause.field?.split('.')[0];
			if (cause.code === 'invalid' && (list === 'add' || list === 'remove')) {
				return fail<AdminActionFailure>(400, { field: 'members' });
			}
			return translationFailure(cause);
		},
		fallbackField: 'name'
	}),

	remove: formAction(deleteAccessGroup, {
		read: (_form, event) => ({ id: event.params.id }),
		...landOn('/admin/groups'),
		fallbackField: 'id'
	})
};
