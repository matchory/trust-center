import { fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { localizePath } from '#lib/i18n/locale.ts';
import {
	createGroup,
	listGroups,
	reorderGroups,
	setGroupTranslation
} from '#lib/server/access/groups.ts';
import {
	type AdminActionFailure,
	duplicateFail,
	readTranslations,
	typedValues
} from '#lib/server/admin/actions.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { accessGroup } from '#lib/server/db/schema/index.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { auditName, orderListField } from '#lib/server/ops/content/shared.ts';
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

// Access configuration, not content: not on the operations layer, so these actions record their own
// events.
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
			await db.transaction(async (tx) => {
				const slug = await freeSlug(tx, accessGroup.slug, base);
				const id = await createGroup(tx, { slug });
				for (const [locale, values] of read.values) {
					await setGroupTranslation(tx, id, locale, {
						name: values.name!,
						description: values.description ?? null
					});
				}
				const [created] = await tx
					.select({ position: accessGroup.position })
					.from(accessGroup)
					.where(eq(accessGroup.id, id));
				await recordEvent(tx, {
					action: 'access_group.created',
					actor: { type: 'staff', id: event.locals.staff!.id },
					subjectType: 'access_group',
					subjectId: id,
					ip: clientIp(event) ?? undefined,
					meta: { name: auditName({ [defaultLocale]: name }), slug, position: created!.position }
				});
			});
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

		const db = getDb();
		const done = await db.transaction(async (tx) => {
			const outcome = await reorderGroups(
				tx,
				ids,
				expected.data.length > 0 ? expected.data : undefined
			);
			if (outcome === 'unchanged') return true;
			if (outcome !== 'done') return false;
			await recordEvent(tx, {
				action: 'access_group.reordered',
				actor: { type: 'staff', id: event.locals.staff!.id },
				subjectType: 'access_group',
				ip: clientIp(event) ?? undefined,
				meta: { ids }
			});
			return true;
		});
		if (!done) {
			return fail<AdminActionFailure>(409, { field: 'ids', message: 'precondition' });
		}
		return { saved: true };
	}
};
