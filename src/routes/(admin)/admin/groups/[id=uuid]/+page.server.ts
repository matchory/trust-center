import { error, fail, redirect } from '@sveltejs/kit';
import { nameOf } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import {
	deleteGroup,
	getGroup,
	groupSchema,
	setGroupTranslation,
	updateGroup
} from '#lib/server/access/groups.ts';
import { ScopeGroupInUse } from '#lib/server/access/scope.ts';
import {
	type AdminActionFailure,
	saveMetaAction,
	saveTranslationsAction
} from '#lib/server/admin/actions.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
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
	// The meta half is `saveMetaAction` at its plainest — slug and position, no
	// published state — exactly as `/admin/rules/[id]` uses it.
	saveMeta: saveMetaAction({
		type: 'access_group',
		schema: groupSchema,
		read: (form) => ({
			slug: form.get('slug'),
			position: form.get('position') ?? 0,
			ndaTemplateId: form.get('ndaTemplateId') || null
		}),
		update: (db, id, data) => updateGroup(db, id, data),
		fallbackField: 'slug'
	}),

	saveTranslations: saveTranslationsAction({
		type: 'access_group',
		required: ['name'],
		optional: ['description'],
		set: (db, id, locale, values) =>
			setGroupTranslation(db, id, locale, {
				name: values.name!,
				description: values.description ?? null
			})
	}),

	remove: async (event) => {
		const db = getDb();
		// Read before the delete: the audit row is the only place a deleted group
		// survives, and "what was in that group" is asked afterwards.
		const group = await getGroup(db, event.params.id);
		if (!group) error(404, 'Group not found');

		try {
			await deleteGroup(db, event.params.id);
		} catch (cause) {
			// A grant still names this group, and deleting it would silently
			// narrow that grant. The operator revokes or re-scopes first.
			if (cause instanceof ScopeGroupInUse)
				return fail<AdminActionFailure>(409, { field: 'group', message: 'in_use' });
			throw cause;
		}

		await recordEvent(db, {
			action: 'access_group.deleted',
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: 'access_group',
			subjectId: event.params.id,
			ip: clientIp(event) ?? undefined,
			meta: { slug: group.slug, documentCount: group.documentCount }
		});

		redirect(303, localizePath('/admin/groups', event.locals.locale));
	}
};
