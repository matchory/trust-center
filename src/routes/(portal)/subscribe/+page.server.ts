import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { UPDATE_KINDS, type UpdateKind } from '#lib/content-types.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { enqueueEmail } from '#lib/server/mail/queue.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import {
	issueManageToken,
	managePath,
	subscribe,
	subscriptionLocale
} from '#lib/server/subscriptions/index.ts';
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
		const config = getConfig();
		const ip = clientIp(event);

		for (const key of [
			rateLimitKey('subscribe:email', parsed.data.email),
			rateLimitKey('subscribe:ip', limiterAddress(ip))
		]) {
			const limited = await consumeRateLimit(db, { key, limit: 5, windowSeconds: 3600 });
			if (!limited.allowed) return fail<SubscribeFailure>(429, { field: 'throttled', ...echo });
		}

		const result = await subscribe(db, {
			email: parsed.data.email,
			locale: event.locals.locale,
			topics: parsed.data.topics,
			ttlMinutes: config.magicLinkTtlMinutes
		});

		if (result.kind === 'already') {
			// Changes and records nothing: the caller has not proven the address is theirs. The manage
			// link goes to its mailbox only, never into the response.
			const found = await issueManageToken(db, result.subscriptionId);
			if (found) {
				// Clamped: a link in a locale disabled since would 404.
				const locale = subscriptionLocale(found.locale, config.locales, config.defaultLocale);
				await enqueueEmail(db, {
					to: parsed.data.email,
					template: 'subscription_already',
					locale,
					payload: { url: `${config.baseUrl}${managePath(found.token, locale)}` }
				});
			}
			return { submitted: true };
		}

		await enqueueEmail(db, {
			to: parsed.data.email,
			template: 'subscription_confirm',
			locale: event.locals.locale,
			payload: {
				url: `${config.baseUrl}${localizePath(
					`/subscribe/confirm?token=${encodeURIComponent(result.confirmToken)}`,
					event.locals.locale
				)}`,
				linkTtlMinutes: config.magicLinkTtlMinutes
			}
		});

		await recordEvent(db, {
			actor: { type: 'system', id: null },
			action: 'subscription.requested',
			subjectType: 'subscription',
			subjectId: result.subscriptionId,
			ip: ip ?? undefined,
			ua: event.request.headers.get('user-agent') ?? undefined,
			meta: { topicCount: parsed.data.topics.length }
		});

		// The same answer in every case, so addresses cannot be enumerated.
		return { submitted: true };
	}
};
