import { fail, redirect } from '@sveltejs/kit';
import { type AdminActionFailure, invalidFail } from '#lib/server/admin/actions.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { listLabels } from '#lib/server/access/labels.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { createPrincipal } from '#lib/server/service-principals/store.ts';
import { requireAdmin } from '../guard';
import { addsStrongScope, readPrincipalForm } from '../shared';
import { scopeCoverage } from '../coverage';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);

	return {
		coverage: scopeCoverage(),
		labels: await listLabels(getDb()),
		// The page's own name, for the top bar's last crumb and the tab.
		breadcrumb: m.admin_new_api_client_title()
	};
};

export const actions: Actions = {
	create: async ({ request, locals }) => {
		const staff = requireAdmin(locals);

		const form = await readForm(request);
		const parsed = readPrincipalForm(form);
		if (!parsed.success) return invalidFail(parsed.error, 'name');

		// A strong scope lets the client publish with nobody confirming it, so it
		// is never granted by one checkbox alone.
		if (addsStrongScope([], parsed.data.scopes) && form.get('confirmStrong') !== 'on') {
			return fail<AdminActionFailure>(400, { field: 'scopes', message: 'strong_unconfirmed' });
		}

		// `createPrincipal` records the audit event itself.
		const { id } = await createPrincipal(getDb(), { ...parsed.data, byStaffId: staff.id });

		redirect(303, localizePath(`/admin/api-clients/${id}`, locals.locale));
	}
};
