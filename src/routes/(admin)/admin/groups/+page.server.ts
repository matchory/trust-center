import { fail, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { createGroup, listGroups, reorderGroups } from '#lib/server/access/groups.ts';
import {
	type AdminActionFailure,
	duplicateFail,
	readTranslations,
	typedValues
} from '#lib/server/admin/actions.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { accessGroup } from '#lib/server/db/schema/index.ts';
import { staffAct } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { orderListField } from '#lib/server/ops/content/shared.ts';
import { freeSlug, slugFrom } from '#lib/server/slug.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => ({
	groups: (await listGroups(getDb())).map((group) => ({
		id: group.id,
		slug: group.slug,
		names: group.names,
		held: group.documentCount
	})),
	creating: url.searchParams.has('new')
});

export const actions: Actions = {
	create: async (event) => {
		const form = await readForm(event.request);
		const { locales, defaultLocale } = getConfig();
		const read = readTranslations(form, locales, {
			required: ['name'],
			optional: ['description']
		});
		if ('missing' in read)
			return fail<AdminActionFailure>(400, { ...read.missing, values: typedValues(form) });
		const name = read.values.get(defaultLocale)?.name;
		if (!name)
			return fail<AdminActionFailure>(400, {
				field: 'name',
				locale: defaultLocale,
				values: typedValues(form)
			});
		const base = slugFrom(name);
		if (!base)
			return fail<AdminActionFailure>(400, {
				field: 'slug',
				locale: defaultLocale,
				values: typedValues(form)
			});

		const db = getDb();
		try {
			await createGroup(
				db,
				{
					slug: await freeSlug(db, accessGroup.slug, base),
					texts: new Map(
						[...read.values].map(([locale, values]) => [
							locale,
							{ name: values.name!, description: values.description ?? null }
						])
					)
				},
				staffAct(event)
			);
		} catch (cause) {
			const failure = duplicateFail(cause, 'slug');
			failure.data.values = typedValues(form);
			return failure;
		}
		redirect(303, localizePath('/admin/groups', event.locals.locale));
	},

	reorder: async (event) => {
		const form = await readForm(event.request);
		const parsed = orderListField.safeParse(form.getAll('id').map(String));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'ids' });
		const ids = parsed.data;
		const expected = orderListField.safeParse(form.getAll('expectedOrder').map(String));
		if (!expected.success) return fail<AdminActionFailure>(400, { field: 'ids' });

		const outcome = await reorderGroups(
			getDb(),
			ids,
			expected.data.length > 0 ? expected.data : undefined,
			staffAct(event)
		);
		if (outcome !== 'done' && outcome !== 'unchanged') {
			return fail<AdminActionFailure>(409, { field: 'ids', message: 'precondition' });
		}
		return { saved: true };
	}
};
