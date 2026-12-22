import { error, fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { nameOf } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	changeGroupMembers,
	deleteGroup,
	existingDocumentIds,
	getGroup,
	groupGrantCount,
	lockGroupVersion,
	setGroupAgreement,
	setGroupTranslation,
	touchGroup
} from '#lib/server/access/groups.ts';
import { ScopeGroupInUse } from '#lib/server/access/scope.ts';
import { type AdminActionFailure, readTranslations } from '#lib/server/admin/actions.ts';
import { queryEvents, recordEvent } from '#lib/server/audit/index.ts';
import { auditHistory, deletedDocumentNames } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { pgErrorCode } from '#lib/server/db/errors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import { ORDER_LIST_MAX } from '#lib/server/ops/content/shared.ts';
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
		// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		history: await auditHistory(db, events),
		breadcrumb: [{ label: m.nav_groups(), path: LIST }, { label: name }]
	};
};

const agreementInput = z.string().uuid().nullable();
const idsInput = z.array(z.string().uuid()).max(ORDER_LIST_MAX);

// Document groups are access configuration, not a content type, so they are
// not on the operations layer and these actions write and record themselves.
export const actions: Actions = {
	// The editor's one save: the agreement, the names and the members, each
	// only if the save bar says it changed, in one transaction against the
	// version the page loaded, each with its own event. Without JavaScript the
	// bar sends no `_changed` and nothing can tell what changed, so all run.
	save: async (event) => {
		const form = await readForm(event.request);
		const changed = form.getAll('_changed').map(String);
		const all = changed.length === 0;
		const agreementChanged = all || changed.includes('ndaTemplateId');
		const namesChanged =
			all || changed.some((name) => name.startsWith('name.') || name.startsWith('description.'));
		const membersChanged = all || changed.includes('members');

		const agreement = agreementInput.safeParse(form.get('ndaTemplateId') || null);
		if (!agreement.success) return fail<AdminActionFailure>(400, { field: 'ndaTemplateId' });
		// The picker's chips, or without JavaScript its list; and what the page
		// loaded, so only what this person changed moves (a document's own editor
		// may have changed its groups meanwhile).
		const members = idsInput.safeParse(
			(form.has('_members_noscript')
				? form.getAll('members_noscript')
				: form.getAll('members')
			).map(String)
		);
		const loaded = idsInput.safeParse(form.getAll('_membersLoaded').map(String));
		if (!members.success || !loaded.success) {
			return fail<AdminActionFailure>(400, { field: 'members' });
		}
		const expected = String(form.get('expectedUpdatedAt') ?? '');

		const db = getDb();
		const actor = { type: 'staff' as const, id: event.locals.staff!.id };
		const ip = clientIp(event) ?? undefined;
		const audited = { actor, subjectType: 'access_group', subjectId: event.params.id, ip };
		try {
			const outcome = await db.transaction(async (tx) => {
				const version = await lockGroupVersion(tx, event.params.id, expected);
				if (version !== 'ok') return version;
				const group = (await getGroup(tx, event.params.id))!;
				// Under the lock, which is what says which names there are to clear,
				// and before anything is written: a refusal returns, it does not throw.
				const read = readTranslations(
					form,
					getConfig().locales,
					{ required: ['name'], optional: ['description'] },
					Object.keys(group.names)
				);
				if (namesChanged && 'missing' in read) return read;

				if (agreementChanged && agreement.data !== group.ndaTemplateId) {
					await setGroupAgreement(tx, event.params.id, agreement.data);
					await recordEvent(tx, {
						action: 'access_group.updated',
						...audited,
						meta: { slug: group.slug, position: group.position, ndaTemplateId: agreement.data }
					});
				}

				if (namesChanged && 'values' in read && read.values.size > 0) {
					for (const [locale, values] of read.values) {
						await setGroupTranslation(tx, event.params.id, locale, {
							name: values.name!,
							description: values.description ?? null
						});
					}
					await touchGroup(tx, event.params.id);
					await recordEvent(tx, {
						action: 'access_group.translation.updated',
						...audited,
						meta: { locales: [...read.values.keys()] }
					});
				}

				if (membersChanged) {
					const now = new Set(members.data);
					const before = new Set(loaded.data);
					const { added, removed } = await changeGroupMembers(
						tx,
						event.params.id,
						members.data.filter((id) => !before.has(id)),
						loaded.data.filter((id) => !now.has(id))
					);
					if (added.length + removed.length > 0) {
						await touchGroup(tx, event.params.id);
						// Document ids, not names: a document's title is content, and the
						// ledger names the group; the ids say which moved.
						await recordEvent(tx, {
							action: 'access_group.members.updated',
							...audited,
							meta: { slug: group.slug, added, removed }
						});
					}
				}
				return 'ok';
			});
			if (typeof outcome === 'object') return fail<AdminActionFailure>(400, outcome.missing);
			if (outcome === 'missing') error(404, 'Group not found');
			if (outcome === 'stale') {
				return fail<AdminActionFailure>(409, { field: 'expectedUpdatedAt', message: 'stale' });
			}
		} catch (cause) {
			// The agreement was deleted after the page loaded.
			if (pgErrorCode(cause) === '23503') {
				return fail<AdminActionFailure>(400, { field: 'ndaTemplateId' });
			}
			throw cause;
		}
		// Asked after the save, and of every document the page sent: one deleted
		// since the page loaded is not in the group now, whether it was being
		// added or was a member, and without a word it would just be missing.
		const sent = [...new Set(members.data)];
		const existing = new Set(await existingDocumentIds(db, sent));
		const gone = await deletedDocumentNames(
			db,
			sent.filter((id) => !existing.has(id))
		);
		return { saved: true, gone: [...gone.values()] };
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
