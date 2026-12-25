import { error, fail } from '@sveltejs/kit';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { endpointActions } from '#lib/server/admin/egress-actions.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { EndpointInvalid, getChannel, updateChannel } from '#lib/server/egress/endpoints.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { channelInput } from '../form';
import { requireAdmin } from '../guard';
import type { Actions, PageServerLoad } from './$types';

const {
	actor,
	onExisting,
	actions: shared
} = endpointActions('channel', requireAdmin, 'Channel not found');

export const load: PageServerLoad = async ({ locals, params }) => {
	requireAdmin(locals);

	const channel = await getChannel(getDb(), params.id);
	if (!channel) error(404, 'Channel not found');

	return { breadcrumb: channel.name, channel, egressEnabled: getConfig().egress.enabled };
};

export const actions: Actions = {
	...shared,

	save: async (event) => {
		const who = actor(event);
		const form = await readForm(event.request);

		try {
			await onExisting(() => updateChannel(getDb(), event.params.id, channelInput(form), who));
		} catch (cause) {
			if (cause instanceof EndpointInvalid) {
				return fail<AdminActionFailure>(400, { field: cause.field });
			}
			throw cause;
		}
		return { saved: true };
	}
};
