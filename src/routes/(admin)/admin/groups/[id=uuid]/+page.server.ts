import { error, fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { nameOf } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	deleteGroup,
	getGroup,
	groupGrantCount,
	setGroupTranslation
} from '#lib/server/access/groups.ts';
import { ScopeGroupInUse } from '#lib/server/access/scope.ts';
import { type AdminActionFailure, readTranslations } from '#lib/server/admin/actions.ts';
import { queryEvents, recordEvent } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { pgErrorCode } from '#lib/server/db/errors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { accessGroup } from '#lib/server/db/schema/index.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import type { Actions, PageServerLoad } from './$types';

const LIST = '/admin/groups';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const group = await getGroup(db, params.id);
	if (!group) error(404, 'Group not found');
	const { locales, defaultLocale } = getConfig();
	const [templates, documents, grants, events] = await Promise.all([
		listTemplates(db, locales),
		listDocumentsForAdmin(db),
		groupGrantCount(db, params.id),
		queryEvents(db, { subjectType: 'access_group', subjectId: params.id, limit: 5 })
	]);
	const members = new Set(group.documentIds);
	const name = nameOf(group.names, locals.locale, defaultLocale) ?? group.slug;
	return {
		group,
		name,
		templates,
		members: documents
			.filter((doc) => members.has(doc.id))
			.map((doc) => ({ id: doc.id, slug: doc.slug, titles: doc.titles })),
		grants,
		// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		history: await auditHistory(db, events),
		breadcrumb: [{ label: m.nav_groups(), path: LIST }, { label: name }]
	};
};

const agreementInput = z.string().uuid().nullable();

// Document groups are access configuration, not a content type, so they are
// not on the operations layer and these actions write and record themselves.
export const actions: Actions = {
	// The editor's one save: the agreement and the names, each only if the save
	// bar says it changed, in one transaction, each with its own event as the
	// two forms this replaces recorded. Without JavaScript the bar sends no
	// `_changed` and nothing can tell what changed, so both run.
	save: async (event) => {
		const form = await event.request.formData();
		const changed = form.getAll('_changed').map(String);
		const all = changed.length === 0;
		const agreementChanged = all || changed.includes('ndaTemplateId');
		const namesChanged =
			all || changed.some((name) => name.startsWith('name.') || name.startsWith('description.'));

		const read = readTranslations(form, getConfig().locales, {
			required: ['name'],
			optional: ['description']
		});
		if ('missing' in read) return fail<AdminActionFailure>(400, read.missing);
		const agreement = agreementInput.safeParse(form.get('ndaTemplateId') || null);
		if (!agreement.success) return fail<AdminActionFailure>(400, { field: 'ndaTemplateId' });

		const db = getDb();
		const actor = { type: 'staff' as const, id: event.locals.staff!.id };
		const ip = clientIp(event) ?? undefined;
		try {
			await db.transaction(async (tx) => {
				const [row] = await tx
					.select({ slug: accessGroup.slug, position: accessGroup.position })
					.from(accessGroup)
					.where(eq(accessGroup.id, event.params.id))
					.for('no key update');
				if (!row) error(404, 'Group not found');

				if (agreementChanged) {
					await tx
						.update(accessGroup)
						.set({ ndaTemplateId: agreement.data })
						.where(eq(accessGroup.id, event.params.id));
					await recordEvent(tx, {
						action: 'access_group.updated',
						actor,
						subjectType: 'access_group',
						subjectId: event.params.id,
						ip,
						meta: { slug: row.slug, position: row.position, ndaTemplateId: agreement.data }
					});
				}

				if (namesChanged && read.values.size > 0) {
					for (const [locale, values] of read.values) {
						await setGroupTranslation(tx, event.params.id, locale, {
							name: values.name!,
							description: values.description ?? null
						});
					}
					await recordEvent(tx, {
						action: 'access_group.translation.updated',
						actor,
						subjectType: 'access_group',
						subjectId: event.params.id,
						ip,
						meta: { locales: [...read.values.keys()] }
					});
				}
			});
		} catch (cause) {
			// The agreement was deleted after the page loaded.
			if (pgErrorCode(cause) === '23503') {
				return fail<AdminActionFailure>(400, { field: 'ndaTemplateId' });
			}
			throw cause;
		}
		return { saved: true };
	},

	remove: async (event) => {
		const db = getDb();
		// Read before the delete: the audit row is the only place a deleted group
		// survives, and "what was in that group" is asked afterwards.
		const group = await getGroup(db, event.params.id);
		if (!group) redirect(303, localizePath(LIST, event.locals.locale));

		try {
			await deleteGroup(db, event.params.id);
		} catch (cause) {
			// A grant still names this group, and deleting it would silently
			// narrow that grant. The operator revokes or re-scopes first.
			if (cause instanceof ScopeGroupInUse)
				return fail<AdminActionFailure>(409, { field: 'id', message: 'precondition' });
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

		redirect(303, localizePath(LIST, event.locals.locale));
	}
};
