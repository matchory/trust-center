import { error, fail, redirect } from '@sveltejs/kit';
import { nameOf } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import {
	deleteGroup,
	getGroup,
	groupSchema,
	setGroupTranslations,
	updateGroup
} from '#lib/server/access/groups.ts';
import { ScopeGroupInUse } from '#lib/server/access/scope.ts';
import {
	type AdminActionFailure,
	duplicateFail,
	invalidFail,
	readTranslations
} from '#lib/server/admin/actions.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const group = await getGroup(db, params.id);
	if (!group) error(404, 'Group not found');
	const templates = await listTemplates(db, getConfig().locales);
	return {
		group,
		breadcrumb: nameOf(group.names, locals.locale, getConfig().defaultLocale) ?? group.slug,
		templates
	};
};

export const actions: Actions = {
	saveMeta: async (event) => {
		const form = await event.request.formData();
		const parsed = groupSchema.safeParse({
			slug: form.get('slug'),
			position: form.get('position') ?? 0,
			ndaTemplateId: form.get('ndaTemplateId') || null
		});
		if (!parsed.success) return invalidFail(parsed.error, 'slug');

		let found: boolean;
		try {
			found = await updateGroup(getDb(), event.params.id, parsed.data, staffAct(event));
		} catch (cause) {
			// Renaming one group's slug onto another's is the same mistake as typing
			// a taken one on the create form.
			return duplicateFail(cause, 'slug');
		}
		// A form from a tab left open after the group was deleted changes nothing.
		if (!found) error(404, 'Not found');
		return { saved: true };
	},

	saveTranslations: async (event) => {
		const read = readTranslations(await event.request.formData(), getConfig().locales, {
			required: ['name'],
			optional: ['description']
		});
		if ('missing' in read) return fail<AdminActionFailure>(400, read.missing);

		const values = new Map(
			[...read.values].map(([locale, entry]) => [
				locale,
				{ name: entry.name!, description: entry.description ?? null }
			])
		);
		if (!(await setGroupTranslations(getDb(), event.params.id, values, staffAct(event)))) {
			error(404, 'Not found');
		}
		return { saved: true };
	},

	remove: async (event) => {
		let found: boolean;
		try {
			found = await deleteGroup(getDb(), event.params.id, staffAct(event));
		} catch (cause) {
			// A grant still names this group, and deleting it would silently
			// narrow that grant. The operator revokes or re-scopes first.
			if (cause instanceof ScopeGroupInUse)
				return fail<AdminActionFailure>(409, { field: 'group', message: 'in_use' });
			throw cause;
		}
		if (!found) error(404, 'Group not found');

		redirect(303, localizePath('/admin/groups', event.locals.locale));
	}
};
