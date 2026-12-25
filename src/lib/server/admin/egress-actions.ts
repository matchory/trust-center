import { error, fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	deleteEndpoint,
	EndpointInvalid,
	sendTestEvent,
	setEndpointEnabled
} from '#lib/server/egress/endpoints.ts';
import { FAMILIES, type EndpointFamily } from '#lib/server/egress/family.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';

type EndpointEvent = RequestEvent<{ id: string }>;

/** What a webhook's page and a notification channel's page both do. */
export function endpointActions(
	family: EndpointFamily,
	requireAdmin: (locals: App.Locals) => { id: string },
	notFound: string
) {
	const actor = (event: EndpointEvent) => ({
		staffUserId: requireAdmin(event.locals).id,
		ip: clientIp(event)
	});

	async function onExisting<T>(run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (cause) {
			if (cause instanceof EndpointInvalid && cause.field === 'id') error(404, notFound);
			throw cause;
		}
	}

	return {
		actor,
		onExisting,
		actions: {
			enable: async (event: EndpointEvent) => {
				const who = actor(event);
				const form = await readForm(event.request);
				const skipBacklog = form.get('skipBacklog') === 'true';
				try {
					await onExisting(() =>
						setEndpointEnabled(
							getDb(),
							family,
							event.params.id,
							{ enabled: true, skipBacklog },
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

			disable: async (event: EndpointEvent) => {
				const who = actor(event);
				const form = await readForm(event.request);
				const reason = String(form.get('reason') ?? '');
				await onExisting(() =>
					setEndpointEnabled(getDb(), family, event.params.id, { enabled: false, reason }, who)
				);
				return { saved: true };
			},

			test: async (event: EndpointEvent) => {
				requireAdmin(event.locals);
				return { test: await onExisting(() => sendTestEvent(getDb(), family, event.params.id)) };
			},

			delete: async (event: EndpointEvent) => {
				const who = actor(event);
				await onExisting(() => deleteEndpoint(getDb(), family, event.params.id, who));
				redirect(303, localizePath(FAMILIES[family].page, event.locals.locale));
			}
		}
	};
}
