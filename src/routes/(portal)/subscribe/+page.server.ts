import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { UPDATE_KINDS, type UpdateKind } from '#lib/content-types.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp, limiterAddress, requestOrigin } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import { subscribe } from '#lib/server/subscriptions/index.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ setHeaders }) => {
	// A public form, identical for everyone, so it stays cacheable exactly as
	// /request is. The confirm and manage pages are NOT — they carry a token,
	// and spec §10.3 is where that divergence is argued.
	setHeaders({ 'cache-control': 'public, max-age=0, s-maxage=60, must-revalidate' });
};

// The submitted choices travel back with every refusal so the page can redraw
// the form as the visitor left it: without script the page is rebuilt from this
// payload alone. Only valid kinds are echoed, never an arbitrary string.
type SubscribeFailure = { field: string; topics: UpdateKind[]; email: string };

const schema = z.object({
	email: z.string().trim().toLowerCase().email(),
	// Refused here rather than by a constraint: a subscription that matches
	// nothing is a row that exists to send no mail, and would read as a bug
	// from both ends (spec §5).
	topics: z.array(z.enum(UPDATE_KINDS)).min(1)
});

export const actions: Actions = {
	default: async (event) => {
		const form = await event.request.formData();
		const parsed = schema.safeParse({
			email: form.get('email'),
			topics: form.getAll('topics').map(String)
		});
		const echo = {
			topics: UPDATE_KINDS.filter((kind) => form.getAll('topics').includes(kind)),
			email: String(form.get('email') ?? '')
		};

		if (!parsed.success) {
			return fail<SubscribeFailure>(400, {
				field: String(parsed.error.issues[0]?.path[0] ?? 'email'),
				...echo
			});
		}

		const db = getDb();
		const ip = clientIp(event);

		// Two limiters, mirroring /request: the email limiter stops one address
		// being mail-bombed, the ip limiter stops one client enumerating many. A
		// null ip falls back to a shared bucket rather than skipping the check.
		for (const key of [
			rateLimitKey('subscribe:email', parsed.data.email),
			rateLimitKey('subscribe:ip', limiterAddress(ip))
		]) {
			const limited = await consumeRateLimit(db, { key, limit: 5, windowSeconds: 3600 });
			if (!limited.allowed) return fail<SubscribeFailure>(429, { field: 'throttled', ...echo });
		}

		// The one mail each case sends, and the event, are `subscribe`'s.
		await subscribe(db, {
			email: parsed.data.email,
			locale: event.locals.locale,
			topics: parsed.data.topics,
			origin: requestOrigin(event)
		});

		// Identical in all three cases. This is the enumeration resistance: known
		// address, unknown address and confirmed address all end here.
		return { submitted: true };
	}
};
