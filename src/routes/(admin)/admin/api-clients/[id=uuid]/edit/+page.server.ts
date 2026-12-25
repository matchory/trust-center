import { error, fail, redirect } from '@sveltejs/kit';
import { type AdminActionFailure, invalidFail } from '#lib/server/admin/actions.ts';
import { isScope } from '#lib/scopes.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { listLabels } from '#lib/server/access/labels.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { getPrincipal, updatePrincipal } from '#lib/server/service-principals/store.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { m } from '#lib/paraglide/messages.js';
import { requireAdmin } from '../../guard';
import { scopeCoverage } from '../../coverage';
import { addsStrongScope, readPrincipalForm } from '../../shared';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	requireAdmin(locals);

	const principal = await getPrincipal(getDb(), params.id);
	if (!principal) error(404);

	return {
		breadcrumb: [
			{ label: principal.name, path: `/admin/api-clients/${principal.id}` },
			{ label: m.admin_api_client_edit() }
		],
		coverage: scopeCoverage(),
		labels: await listLabels(getDb()),
		principal: {
			name: principal.name,
			description: principal.description,
			scopes: principal.scopes.filter(isScope),
			labelIds: principal.labelIds,
			updatedAt: principal.updatedAt
		}
	};
};

export const actions: Actions = {
	update: async ({ request, locals, params }) => {
		const staff = requireAdmin(locals);
		const db = getDb();

		const form = await readForm(request);
		const parsed = readPrincipalForm(form);
		if (!parsed.success) return invalidFail(parsed.error, 'name');

		const stale = () =>
			fail<AdminActionFailure>(409, { field: 'expectedUpdatedAt', message: 'stale' });
		const expectedUpdatedAt = String(form.get('expectedUpdatedAt') ?? '');
		// `updatePrincipal` checks the version again under its lock; at that version these scopes hold.
		const current = await getPrincipal(db, params.id);
		if (!current) error(404);
		if (current.updatedAt.toISOString() !== expectedUpdatedAt) return stale();

		if (
			addsStrongScope(current.scopes.filter(isScope), parsed.data.scopes) &&
			form.get('confirmStrong') !== 'on'
		) {
			return fail<AdminActionFailure>(400, { field: 'scopes', message: 'strong_unconfirmed' });
		}

		const outcome = await updatePrincipal(db, {
			id: params.id,
			expectedUpdatedAt,
			...parsed.data,
			byStaffId: staff.id
		});
		if (outcome === 'missing') error(404);
		if (outcome === 'stale') return stale();

		redirect(303, localizePath(`/admin/api-clients/${params.id}`, locals.locale));
	}
};
