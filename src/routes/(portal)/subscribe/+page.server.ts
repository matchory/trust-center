import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { UPDATE_KINDS, type UpdateKind } from '#lib/content-types.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp, limiterAddress, requestOrigin } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import { subscribe } from '#lib/server/subscriptions/index.ts';
import { PORTAL_CACHE_CONTROL } from '#lib/portal/cache.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ setHeaders }) => {
	setHeaders({ 'cache-control': PORTAL_CACHE_CONTROL });
};

type SubscribeFailure = { field: string; topics: UpdateKind[]; email: string };

const schema = z.object({
	email: z.string().trim().toLowerCase().email(),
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

		for (const key of [
			rateLimitKey('subscribe:email', parsed.data.email),
			rateLimitKey('subscribe:ip', limiterAddress(ip))
		]) {
			const limited = await consumeRateLimit(db, { key, limit: 5, windowSeconds: 3600 });
			if (!limited.allowed) return fail<SubscribeFailure>(429, { field: 'throttled', ...echo });
		}

		await subscribe(db, {
			email: parsed.data.email,
			locale: event.locals.locale,
			topics: parsed.data.topics,
			origin: requestOrigin(event)
		});

		// The same answer in every case, so addresses cannot be enumerated.
		return { submitted: true };
	}
};
