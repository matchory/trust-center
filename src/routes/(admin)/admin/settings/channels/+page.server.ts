import { fail, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { typedValues, type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	connectedChannels,
	createChannel,
	EndpointInvalid,
	listChannels
} from '#lib/server/egress/endpoints.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { channelInput } from './form';
import { requireAdmin } from './guard';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	requireAdmin(locals);

	return {
		channels: await listChannels(getDb()),
		egressEnabled: getConfig().egress.enabled,
		connected: connectedChannels().length > 0,
		creating: url.searchParams.has('new')
	};
};

export const actions: Actions = {
	create: async (event) => {
		const staff = requireAdmin(event.locals);
		const form = await readForm(event.request);

		let id: string;
		try {
			id = await createChannel(getDb(), channelInput(form), {
				staffUserId: staff.id,
				ip: clientIp(event)
			});
		} catch (cause) {
			if (cause instanceof EndpointInvalid) {
				const topics = form.getAll('topics').join(',');
				return fail<AdminActionFailure>(400, {
					field: cause.field,
					values: { ...typedValues(form), topics }
				});
			}
			throw cause;
		}

		redirect(303, localizePath(`/admin/settings/channels/${id}`, event.locals.locale));
	}
};
