import { error, fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { UPDATE_KINDS } from '#lib/content-types.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import {
	managePath,
	saveSubscription,
	subscriptionByManageToken,
	subscriptionLocale,
	unsubscribe
} from '#lib/server/subscriptions/index.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ setHeaders, url }) => {
	// Not `no-referrer`: a form then posts `Origin: null`, which is refused.
	setHeaders({ 'cache-control': 'no-store', 'referrer-policy': 'same-origin' });

	// Before the token lookup: after `unsubscribe` redirects here the row is gone.
	if (url.searchParams.get('gone') === '1' && !url.searchParams.has('token')) {
		return { gone: true as const };
	}

	const token = url.searchParams.get('token') ?? '';
	const found = await subscriptionByManageToken(getDb(), token);
	// The same answer for an unknown token and a removed subscription, so a token says
	// nothing about an address.
	if (!found) error(404, { message: 'Not found', code: 'subscription-link' });

	const config = getConfig();
	return {
		gone: false as const,
		token,
		// Not `topics`: that key is the layout's.
		chosen: found.topics,
		saved: url.searchParams.get('saved') === '1',
		selectedLocale: subscriptionLocale(found.locale, config.locales, config.defaultLocale),
		availableLocales: [...config.locales]
	};
};

const saveSchema = z.object({
	topics: z.array(z.enum(UPDATE_KINDS)).min(1),
	locale: z.string()
});

export const actions: Actions = {
	save: async (event) => {
		const form = await event.request.formData();
		const found = await subscriptionByManageToken(getDb(), String(form.get('token') ?? ''));
		if (!found) error(404, { message: 'Not found', code: 'subscription-link' });

		const parsed = saveSchema.safeParse({
			topics: form.getAll('topics').map(String),
			locale: form.get('locale')
		});
		if (!parsed.success) return fail(400, { field: 'topics' });

		const config = getConfig();
		const locale = subscriptionLocale(parsed.data.locale, config.locales, config.defaultLocale);

		await saveSubscription(getDb(), found.id, { locale, topics: parsed.data.topics });

		await recordEvent(getDb(), {
			actor: { type: 'subscriber', id: found.id },
			action: 'subscription.topics_changed',
			subjectType: 'subscription',
			subjectId: found.id,
			ip: clientIp(event) ?? undefined,
			ua: event.request.headers.get('user-agent') ?? undefined,
			meta: { topicCount: parsed.data.topics.length, locale }
		});

		redirect(303, `${managePath(found.manageToken, locale)}&saved=1`);
	},

	unsubscribe: async (event) => {
		const form = await event.request.formData();
		const found = await subscriptionByManageToken(getDb(), String(form.get('token') ?? ''));
		if (!found) redirect(303, localizePath('/subscribe/manage?gone=1', event.locals.locale));

		await unsubscribe(getDb(), found.id);

		await recordEvent(getDb(), {
			// Recorded after the delete: `actor_id` naming a row that is gone is intended.
			actor: { type: 'subscriber', id: found.id },
			action: 'subscription.unsubscribed',
			subjectType: 'subscription',
			subjectId: found.id,
			ip: clientIp(event) ?? undefined,
			ua: event.request.headers.get('user-agent') ?? undefined
		});

		// A redirect: the `load` that runs after an action would 404 on the deleted row.
		redirect(303, localizePath('/subscribe/manage?gone=1', event.locals.locale));
	}
};
