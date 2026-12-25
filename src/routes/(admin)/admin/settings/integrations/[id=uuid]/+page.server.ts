import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { error, fail } from '@sveltejs/kit';
import { endpointActions } from '#lib/server/admin/egress-actions.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	actionRates,
	bumpSecretVersion,
	EndpointInvalid,
	getEndpoint,
	HIGH_FREQUENCY_WEEKLY_EVENTS,
	highFrequencyPatterns,
	revealEndpointSecret,
	updateEndpoint
} from '#lib/server/egress/endpoints.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { requireAdmin } from '../guard';
import { parsePatterns } from '../patterns';
import type { Actions, PageServerLoad } from './$types';

const {
	actor,
	onExisting,
	actions: shared
} = endpointActions('webhook', requireAdmin, 'Endpoint not found');

export const load: PageServerLoad = async ({ locals, params }) => {
	requireAdmin(locals);

	const db = getDb();
	const [endpoint, rates] = await Promise.all([getEndpoint(db, params.id), actionRates(db)]);
	if (!endpoint) error(404, 'Endpoint not found');

	const highFrequency = highFrequencyPatterns(endpoint.patterns, rates);

	return {
		breadcrumb: endpoint.name,
		endpoint,
		highFrequency,
		threshold: HIGH_FREQUENCY_WEEKLY_EVENTS,
		egressEnabled: getConfig().egress.enabled,
		signingKeyConfigured: getConfig().egress.signingKey !== undefined
	};
};

export const actions: Actions = {
	...shared,

	save: async (event) => {
		const who = actor(event);
		const form = await readForm(event.request);

		try {
			await onExisting(() =>
				updateEndpoint(
					getDb(),
					event.params.id,
					{
						name: String(form.get('name') ?? ''),
						url: String(form.get('url') ?? ''),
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

	rotate: async (event) => {
		const who = actor(event);
		const secretVersion = await onExisting(() => bumpSecretVersion(getDb(), event.params.id, who));
		return { secretVersion };
	},

	// An action, not part of the load: the secret would otherwise sit in every cached copy of the page.
	reveal: async (event) => {
		requireAdmin(event.locals);
		const outcome = await onExisting(() => revealEndpointSecret(getDb(), event.params.id));

		return 'secret' in outcome ? { secret: outcome.secret } : fail(400, {});
	}
};
