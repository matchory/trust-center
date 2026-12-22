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
	// A public form, identical for everyone, so it stays cacheable exactly as
	// /request is. The confirm and manage pages are NOT — they carry a token,
	// and spec §10.3 is where that divergence is argued.
	setHeaders({ 'cache-control': PORTAL_CACHE_CONTROL });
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
		const config = getConfig();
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

		const result = await subscribe(db, {
			email: parsed.data.email,
			locale: event.locals.locale,
			topics: parsed.data.topics,
			ttlMinutes: config.magicLinkTtlMinutes
		});

		if (result.kind === 'already') {
			// Changes nothing and audits nothing (P4.4, P4.17): an unauthenticated
			// caller must not edit — or append audit rows against — a stranger's
			// subscription. The mail is the only trace, and outbound_email holds it.
			// It carries the manage link, which is the recovery path for someone
			// who has lost every mail we sent them.
			//
			// The token is issued here rather than returned by `subscribe`, so a
			// stranger's credential never reaches a response body — only their
			// mailbox. Null only when an unsubscribe has just removed the row.
			//
			// The subscription's own locale, not the submitter's (spec §6.4): a
			// re-submission from a browser in another language must still mail the
			// address the language it originally chose, with a matching link.
			const found = await issueManageToken(db, result.subscriptionId);
			if (found) {
				// Clamped, as every other subscriber-facing mail is: a locale the
				// operator has since disabled would make this recovery link 404.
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
			// `system`, not `subscriber`: nobody has proven they control that
			// address yet, exactly as `access_request.submitted` reasons. The
			// `subscriber` actor starts at confirmation, which is the moment
			// consent becomes a fact worth attributing (spec §10.1).
			actor: { type: 'system', id: null },
			action: 'subscription.requested',
			subjectType: 'subscription',
			subjectId: result.subscriptionId,
			ip: ip ?? undefined,
			ua: event.request.headers.get('user-agent') ?? undefined,
			// No address and no topic list: spec §10.2 confines subscriber personal
			// data to ip, ua and actor_id. The row itself holds the rest.
			meta: { topicCount: parsed.data.topics.length }
		});

		// Identical in all three cases. This is the enumeration resistance: known
		// address, unknown address and confirmed address all end here.
		return { submitted: true };
	}
};
