import { error, fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { nameOf } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import {
	changeGroupMembers,
	deleteGroup,
	existingDocumentIds,
	getGroup,
	groupGrantCounts,
	lockGroupVersion,
	setGroupAgreement,
	setGroupTranslation,
	touchGroup
} from '#lib/server/access/groups.ts';
import { ScopeGroupInUse } from '#lib/server/access/scope.ts';
import { type AdminActionFailure, readTranslations } from '#lib/server/admin/actions.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { deletedDocumentNames, subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { pgErrorCode } from '#lib/server/db/errors.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import { changedIn } from '#lib/server/ops/adapters/form.ts';
import { auditName, orderListField } from '#lib/server/ops/content/shared.ts';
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

export const actions: Actions = {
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
				// Before anything is written: a refusal returns, which does not roll the transaction back.
				const read = readTranslations(
					form,
					getConfig().locales,
					{ required: ['name'], optional: ['description'] },
					Object.keys(group.names)
				);
				if (namesChanged && 'missing' in read) return read;
				const renamed: Map<string, Record<string, string | null>> = namesChanged && 'values' in read
					? read.values
					: new Map();
				const name = auditName({
					...group.names,
					...Object.fromEntries([...renamed].map(([locale, values]) => [locale, values.name!]))
				});

				if (agreementChanged && agreement.data !== group.ndaTemplateId) {
					await setGroupAgreement(tx, event.params.id, agreement.data);
					await recordEvent(tx, {
						action: 'access_group.updated',
						...audited,
						meta: {
							name,
							slug: group.slug,
							position: group.position,
							ndaTemplateId: agreement.data
						}
					});
				}

				if (renamed.size > 0) {
					for (const [locale, values] of renamed) {
						await setGroupTranslation(tx, event.params.id, locale, {
							name: values.name!,
							description: values.description ?? null
						});
					}
					await touchGroup(tx, event.params.id);
					await recordEvent(tx, {
						action: 'access_group.translation.updated',
						...audited,
						meta: { name, locales: [...renamed.keys()] }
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
						await recordEvent(tx, {
							action: 'access_group.members.updated',
							...audited,
							meta: { name, slug: group.slug, added, removed }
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
			if (pgErrorCode(cause) === '23503') {
				return fail<AdminActionFailure>(400, { field: 'ndaTemplateId' });
			}
			throw cause;
		}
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
		try {
			await db.transaction(async (tx) => {
				const group = await getGroup(tx, event.params.id);
				if (!group || !(await deleteGroup(tx, event.params.id))) return;
				await recordEvent(tx, {
					action: 'access_group.deleted',
					actor: { type: 'staff', id: event.locals.staff!.id },
					subjectType: 'access_group',
					subjectId: event.params.id,
					ip: clientIp(event) ?? undefined,
					meta: {
						name: auditName(group.names),
						slug: group.slug,
						documentCount: group.documentCount
					}
				});
			});
		} catch (cause) {
			if (cause instanceof ScopeGroupInUse)
				return fail<AdminActionFailure>(409, { field: 'id', message: 'precondition' });
			throw cause;
		}

		redirect(303, localizePath('/admin/groups', event.locals.locale));
	}
};
