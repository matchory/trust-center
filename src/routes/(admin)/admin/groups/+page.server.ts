import { fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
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
import { ORDER_LIST_MAX } from '#lib/server/ops/content/shared.ts';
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

const orderInput = z.array(z.string().uuid()).max(ORDER_LIST_MAX);

// Document groups are access configuration, not a content type, so they are
// not on the operations layer and these actions write and record themselves.
export const actions: Actions = {
	// A group is created from its name, as every other named thing in the
	// console is: the slug is made from the name in the default language, which
	// is therefore required. Lands on the list without `?new`, so the form
	// closes and the new group is the last row.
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
					// Operator configuration, not requester data, so it belongs in meta —
					// the same reasoning `access_rule.created` records.
					meta: { slug, position: created!.position }
				});
			});
		} catch (cause) {
			// Two creates racing for one slug: the loser is told, not given a 500.
			const failure = duplicateFail(cause, 'slug');
			failure.data.values = typedValues(form);
			return failure;
		}
		redirect(303, localizePath('/admin/groups', event.locals.locale));
	},

	// The console posts the order it shows and the order it loaded: a group
	// moved, added or deleted since the page loaded is refused as stale and
	// leaves the order as it was.
	reorder: async (event) => {
		const form = await readForm(event.request);
		const parsed = orderInput.safeParse(form.getAll('id').map(String));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'ids' });
		const ids = parsed.data;
		// The order the page loaded: a move somebody else made since is refused
		// as stale rather than overwritten.
		const expected = orderInput.safeParse(form.getAll('expectedOrder').map(String));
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
			// About the list, not one group: no subject id, and no name.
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
