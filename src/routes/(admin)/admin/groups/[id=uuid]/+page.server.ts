import { error, fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { nameOf } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import {
	deleteGroup,
	existingDocumentIds,
	getGroup,
	groupGrantCounts,
	removeGroupTranslation,
	saveGroup
} from '#lib/server/access/groups.ts';
import { ScopeGroupInUse } from '#lib/server/access/scope.ts';
import {
	type AdminActionFailure,
	invalidFail,
	readTranslations
} from '#lib/server/admin/actions.ts';
import { deletedDocumentNames, subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { pgErrorCode } from '#lib/server/db/errors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import { changedIn } from '#lib/server/ops/adapters/form.ts';
import { orderListField } from '#lib/server/ops/content/shared.ts';
import { localeField } from '#lib/server/ops/content/translation-removal.ts';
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

const agreementInput = z.string().uuid().nullable();
const removalInput = z.object({ expectedUpdatedAt: z.string(), locale: localeField });

export const actions: Actions = {
	removeTranslation: async (event) => {
		const form = await readForm(event.request);
		const parsed = removalInput.safeParse({
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			locale: form.get('locale')
		});
		if (!parsed.success) return invalidFail(parsed.error, 'locale');
		const outcome = await removeGroupTranslation(
			getDb(),
			event.params.id,
			parsed.data,
			staffAct(event)
		);
		if (outcome === 'missing') error(404, 'Not found');
		if (outcome === 'stale') {
			return fail<AdminActionFailure>(409, { field: 'expectedUpdatedAt', message: 'stale' });
		}
		return { saved: true };
	},

	save: async (event) => {
		const form = await readForm(event.request);
		const changed = changedIn(form);
		const agreementChanged = changed((name) => name === 'ndaTemplateId');
		const namesChanged = changed((name) => /^(name|description)\./.test(name));
		const membersChanged = changed((name) => name === 'members');

		const agreement = agreementInput.safeParse(form.get('ndaTemplateId') || null);
		if (!agreement.success) return fail<AdminActionFailure>(400, { field: 'ndaTemplateId' });
		// Compared with what the choice started from, so a change made in a document's own editor
		// meanwhile stays.
		const members = orderListField.safeParse(
			(form.has('_members_noscript')
				? form.getAll('members_noscript')
				: form.getAll('members')
			).map(String)
		);
		const loaded = orderListField.safeParse(form.getAll('_membersLoaded').map(String));
		if (!members.success || !loaded.success) {
			return fail<AdminActionFailure>(400, { field: 'members' });
		}

		const db = getDb();
		const stale = () =>
			fail<AdminActionFailure>(409, { field: 'expectedUpdatedAt', message: 'stale' });
		const expected = String(form.get('expectedUpdatedAt') ?? '');
		// `saveGroup` checks the version again under its lock; at that version these names still hold.
		const group = await getGroup(db, event.params.id);
		if (!group) error(404, 'Group not found');
		if (group.updatedAt.toISOString() !== expected) return stale();

		const read = readTranslations(
			form,
			getConfig().locales,
			{ required: ['name'], optional: ['description'] },
			Object.keys(group.names)
		);
		if (namesChanged && 'missing' in read) return fail<AdminActionFailure>(400, read.missing);
		const renamed = namesChanged && 'values' in read ? [...read.values] : [];
		const now = new Set(members.data);
		const before = new Set(loaded.data);

		let outcome: Awaited<ReturnType<typeof saveGroup>>;
		try {
			outcome = await saveGroup(
				db,
				event.params.id,
				{
					expectedUpdatedAt: expected,
					ndaTemplateId: agreementChanged ? agreement.data : undefined,
					texts: new Map(
						renamed.map(([locale, values]) => [
							locale,
							{ name: values.name!, description: values.description ?? null }
						])
					),
					members: membersChanged
						? {
								add: members.data.filter((id) => !before.has(id)),
								remove: loaded.data.filter((id) => !now.has(id))
							}
						: { add: [], remove: [] }
				},
				staffAct(event)
			);
		} catch (cause) {
			if (pgErrorCode(cause) === '23503') {
				return fail<AdminActionFailure>(400, { field: 'ndaTemplateId' });
			}
			throw cause;
		}
		if (outcome === 'missing') error(404, 'Group not found');
		if (outcome === 'stale') return stale();

		const sent = [...new Set(members.data)];
		const existing = new Set(await existingDocumentIds(db, sent));
		const gone = await deletedDocumentNames(
			db,
			sent.filter((id) => !existing.has(id))
		);
		return { saved: true, gone: [...gone.values()] };
	},

	remove: async (event) => {
		try {
			await deleteGroup(getDb(), event.params.id, staffAct(event));
		} catch (cause) {
			if (cause instanceof ScopeGroupInUse)
				return fail<AdminActionFailure>(409, { field: 'id', message: 'precondition' });
			throw cause;
		}

		redirect(303, localizePath('/admin/groups', event.locals.locale));
	}
};
