import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { error, fail, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { EGRESS_FORMATS } from '#lib/server/db/schema/index.ts';
import {
	actionRates,
	bumpSecretVersion,
	deleteEndpoint,
	EndpointInvalid,
	getEndpoint,
	HIGH_FREQUENCY_WEEKLY_EVENTS,
	highFrequencyPatterns,
	revealEndpointSecret,
	sendTestEvent,
	setEndpointEnabled,
	updateEndpoint
} from '#lib/server/egress/endpoints.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { requireAdmin } from '../guard';
import { parsePatterns } from '../patterns';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

function actor(event: RequestEvent) {
	return { staffUserId: requireAdmin(event.locals).id, ip: clientIp(event) };
}

async function onExistingEndpoint<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (cause) {
		if (cause instanceof EndpointInvalid && cause.field === 'id') {
			error(404, 'Endpoint not found');
		}
		throw cause;
	}
}

export const load: PageServerLoad = async ({ locals, params }) => {
	requireAdmin(locals);

	const db = getDb();
	const [endpoint, rates] = await Promise.all([getEndpoint(db, params.id), actionRates(db)]);
	if (!endpoint) error(404, 'Endpoint not found');

	const highFrequency = highFrequencyPatterns(endpoint.patterns, rates);

	return {
		breadcrumb: endpoint.name,
		endpoint,
		formats: EGRESS_FORMATS,
		highFrequency,
		threshold: HIGH_FREQUENCY_WEEKLY_EVENTS,
		egressEnabled: getConfig().egress.enabled,
		signingKeyConfigured: getConfig().egress.signingKey !== undefined
	};
};

export const actions: Actions = {
	save: async (event) => {
		const who = actor(event);
		const form = await readForm(event.request);

		try {
			await onExistingEndpoint(() =>
				updateEndpoint(
					getDb(),
					event.params.id,
					{
						name: String(form.get('name') ?? ''),
						url: String(form.get('url') ?? ''),
						format: String(form.get('format') ?? ''),
						patterns: parsePatterns(form.get('patterns'))
					},
					who
				)
			);
		} catch (cause) {
			if (cause instanceof EndpointInvalid) {
				return fail<AdminActionFailure>(400, { field: cause.field });
			}
			throw cause;
		}

		return { saved: true };
	},

	enable: async (event) => {
		const who = actor(event);
		const form = await readForm(event.request);
		const skipBacklog = form.get('skipBacklog') === 'true';
		try {
			await onExistingEndpoint(() =>
				setEndpointEnabled(getDb(), event.params.id, { enabled: true, skipBacklog }, who)
			);
		} catch (cause) {
			if (cause instanceof EndpointInvalid) {
				return fail<AdminActionFailure>(400, { field: cause.field });
			}
			throw cause;
		}
		return { saved: true };
	},

	disable: async (event) => {
		const who = actor(event);
		const form = await readForm(event.request);
		await onExistingEndpoint(() =>
			setEndpointEnabled(
				getDb(),
				event.params.id,
				{ enabled: false, reason: String(form.get('reason') ?? '') },
				who
			)
		);
		return { saved: true };
	},

	rotate: async (event) => {
		const who = actor(event);
		const secretVersion = await onExistingEndpoint(() =>
			bumpSecretVersion(getDb(), event.params.id, who)
		);
		return { secretVersion };
	},

	// An action, not part of the load: the secret would otherwise sit in every cached copy of the page.
	reveal: async (event) => {
		requireAdmin(event.locals);
		const outcome = await onExistingEndpoint(() => revealEndpointSecret(getDb(), event.params.id));

		return 'secret' in outcome ? { secret: outcome.secret } : fail(400, {});
	},

	test: async (event) => {
		requireAdmin(event.locals);
		const outcome = await onExistingEndpoint(() => sendTestEvent(getDb(), event.params.id));
		return { test: outcome };
	},

	delete: async (event) => {
		const who = actor(event);
		await onExistingEndpoint(() => deleteEndpoint(getDb(), event.params.id, who));
		redirect(303, localizePath('/admin/settings/integrations', event.locals.locale));
	}
};
