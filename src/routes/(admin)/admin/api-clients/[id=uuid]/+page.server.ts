import { error, fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { isScope } from '#lib/scopes.ts';
import { listLabels } from '#lib/server/access/labels.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	addKeyCredential,
	addSecretCredential,
	getPrincipal,
	LIVE_CREDENTIAL_LIMIT,
	revokeCredential,
	setPrincipalDisabled
} from '#lib/server/service-principals/store.ts';
import { parsePublicJwk } from '#lib/server/service-principals/keys.ts';
import { requireAdmin } from '../guard';
import { scopeCoverage } from '../coverage';
import { readExpiry } from '../shared';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	requireAdmin(locals);

	const db = getDb();
	const principal = await getPrincipal(db, params.id);
	if (!principal) error(404);

	const [labels, history] = await Promise.all([
		listLabels(db),
		// A client signs in all day, which would push out what people changed.
		subjectHistory(db, 'service_principal', principal.id, { actorType: 'staff' })
	]);

	const now = Date.now();
	const credentials = principal.credentials.map((credential) => ({
		id: credential.id,
		kind: credential.kind,
		createdAt: credential.createdAt,
		expiresAt: credential.expiresAt,
		lastUsedAt: credential.lastUsedAt,
		state: credential.revokedAt
			? ('revoked' as const)
			: credential.expiresAt && credential.expiresAt.getTime() <= now
				? ('expired' as const)
				: ('active' as const)
	}));

	return {
		breadcrumb: principal.name,
		apiEnabled: getConfig().api.enabled,
		coverage: scopeCoverage(),
		credentialLimit: LIVE_CREDENTIAL_LIMIT,
		history,
		principal: {
			id: principal.id,
			name: principal.name,
			description: principal.description,
			clientId: principal.clientId,
			scopes: principal.scopes.filter(isScope),
			labels: labels
				.filter((label) => principal.labelIds.includes(label.id))
				.map((label) => label.name),
			disabled: principal.disabledAt !== null,
			lastCallAt: principal.lastUsedAt,
			credentials
		}
	};
};

const credentialId = z.string().uuid();

export const actions: Actions = {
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
		const kind: 'bearer' | 'secret' = form.get('kind') === 'bearer' ? 'bearer' : 'secret';
		const expiresAt = readExpiry(form);
		if (expiresAt === 'invalid') {
			return fail<AdminActionFailure>(400, {
				field: 'expiresAt',
				message: 'secret',
				values: { kind, expiresAt: String(form.get('expiresAt') ?? '') }
			});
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
		const expiresAt = readExpiry(form);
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

		// The address may hold `?add`, which would leave the form open.
		redirect(303, localizePath(`/admin/api-clients/${params.id}`, locals.locale));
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
