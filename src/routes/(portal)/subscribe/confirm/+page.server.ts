import { fail } from '@sveltejs/kit';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { confirmSubscription } from '#lib/server/subscriptions/index.ts';
import type { Actions, PageServerLoad } from './$types';

/** No lookup on GET: a mail scanner following the link must not be able to confirm. */
export const load: PageServerLoad = async ({ setHeaders, url }) => {
	// The URL holds a token. Not `no-referrer`: a form then posts `Origin: null`, which is refused.
	setHeaders({ 'cache-control': 'no-store', 'referrer-policy': 'same-origin' });
	return { token: url.searchParams.get('token') ?? '' };
};

export const actions: Actions = {
	default: async (event) => {
		const form = await event.request.formData();
		const token = String(form.get('token') ?? '');

		const confirmed = await confirmSubscription(getDb(), token);
		// Unknown, spent and expired look alike, so the answer cannot be used to probe.
		if (!confirmed) return fail(410, { expired: true });

		await recordEvent(getDb(), {
			actor: { type: 'subscriber', id: confirmed.subscriptionId },
			action: 'subscription.confirmed',
			subjectType: 'subscription',
			subjectId: confirmed.subscriptionId,
			ip: clientIp(event) ?? undefined,
			ua: event.request.headers.get('user-agent') ?? undefined
		});

		return { confirmed: true };
	}
};
