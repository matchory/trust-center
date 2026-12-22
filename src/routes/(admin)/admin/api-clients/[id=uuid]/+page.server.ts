import { error, fail } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure, invalidFail } from '#lib/server/admin/actions.ts';
import { isScope } from '#lib/scopes.ts';
import { listLabels } from '#lib/server/access/labels.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	addKeyCredential,
	addSecretCredential,
	getPrincipal,
	revokeCredential,
	setPrincipalDisabled,
	updatePrincipal
} from '#lib/server/service-principals/store.ts';
import { parsePublicJwk } from '#lib/server/service-principals/keys.ts';
import { requireAdmin } from '../guard';
import { scopeCoverage } from '../coverage';
import { addsStrongScope, readExpiry, readPrincipalForm } from '../shared';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	requireAdmin(locals);

	const principal = await getPrincipal(getDb(), params.id);
	if (!principal) error(404);

	return {
		breadcrumb: principal.name,
		apiEnabled: getConfig().api.enabled,
		coverage: scopeCoverage(),
		labels: await listLabels(getDb()),
		principal: {
			id: principal.id,
			name: principal.name,
			description: principal.description,
			clientId: principal.clientId,
			scopes: principal.scopes.filter(isScope),
			labelIds: principal.labelIds,
			disabled: principal.disabledAt !== null,
			lastCallAt: principal.lastUsedAt,
			credentials: principal.credentials
		}
	};
};

const credentialId = z.string().uuid();

export const actions: Actions = {
	update: async ({ request, locals, params }) => {
		const staff = requireAdmin(locals);
		const db = getDb();

		const form = await readForm(request);
		const parsed = readPrincipalForm(form);
		if (!parsed.success) return invalidFail(parsed.error, 'name');

		const current = await getPrincipal(db, params.id);
		if (!current) error(404);

		if (
			addsStrongScope(current.scopes.filter(isScope), parsed.data.scopes) &&
			form.get('confirmStrong') !== 'on'
		) {
			return fail<AdminActionFailure>(400, { field: 'scopes', message: 'strong_unconfirmed' });
		}

		const updated = await updatePrincipal(db, {
			id: params.id,
			...parsed.data,
			byStaffId: staff.id
		});
		if (!updated) error(404);

		return { saved: true };
	},

	setDisabled: async ({ request, locals, params }) => {
		const staff = requireAdmin(locals);

		const form = await readForm(request);
		const disabled = form.get('disabled') === 'true';

		const found = await setPrincipalDisabled(getDb(), {
			id: params.id,
			disabled,
			byStaffId: staff.id
		});
		if (!found) error(404);

		return { disabledSet: true };
	},

	addSecret: async ({ request, locals, params }) => {
		const staff = requireAdmin(locals);

		const form = await readForm(request);
		const kind = form.get('kind') === 'bearer' ? 'bearer' : 'secret';
		const expiresAt = readExpiry(form.get('expiresAt'));
		if (expiresAt === 'invalid') {
			return fail<AdminActionFailure>(400, { field: 'expiresAt', message: 'secret' });
		}

		const added = await addSecretCredential(getDb(), {
			principalId: params.id,
			kind,
			expiresAt,
			byStaffId: staff.id
		});
		if (added === null) {
			if (!(await getPrincipal(getDb(), params.id))) error(404);
			return fail<AdminActionFailure>(409, { field: 'secret', message: 'disabled' });
		}
		if (added === 'limit')
			return fail<AdminActionFailure>(400, { field: 'secret', message: 'limit' });

		return { secret: added.secret, kind };
	},

	addKey: async ({ request, locals, params }) => {
		const staff = requireAdmin(locals);

		const form = await readForm(request);
		const expiresAt = readExpiry(form.get('expiresAt'));
		if (expiresAt === 'invalid') {
			return fail<AdminActionFailure>(400, { field: 'expiresAt', message: 'key' });
		}

		const key = await parsePublicJwk(String(form.get('jwk') ?? '').trim());
		if (!key) return fail<AdminActionFailure>(400, { field: 'jwk' });

		const added = await addKeyCredential(getDb(), {
			principalId: params.id,
			jwk: key.jwk,
			alg: key.alg,
			expiresAt,
			byStaffId: staff.id
		});
		if (added === null) {
			if (!(await getPrincipal(getDb(), params.id))) error(404);
			return fail<AdminActionFailure>(409, { field: 'jwk', message: 'disabled' });
		}
		if (added === 'limit') return fail<AdminActionFailure>(400, { field: 'jwk', message: 'limit' });

		return { keyAdded: true };
	},

	revoke: async ({ request, locals, params }) => {
		const staff = requireAdmin(locals);

		const form = await readForm(request);
		const parsed = credentialId.safeParse(form.get('credentialId'));
		if (!parsed.success) return fail<AdminActionFailure>(400, { field: 'credentialId' });

		const found = await revokeCredential(getDb(), {
			principalId: params.id,
			credentialId: parsed.data,
			byStaffId: staff.id
		});
		if (!found) error(404);

		return { revoked: true };
	}
};
