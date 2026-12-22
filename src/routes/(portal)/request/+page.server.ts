import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { defaultGrantDays } from '#lib/server/access/grants.ts';
import { refusesPersonalEmail, responseTimeDays } from '#lib/server/access/portal-settings.ts';
import {
	RequestRejected,
	requestableDocuments,
	submitRequest
} from '#lib/server/access/requests.ts';
import { PHASE_TIERS } from '#lib/server/access/scope.ts';
import { magicLinkUrl } from '#lib/server/identity/magic-link.ts';
import { requestSignInLink } from '#lib/server/identity/requester.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { hasGatedDocuments, listPortalDocuments } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { enqueueEmail } from '#lib/server/mail/queue.ts';
import { senderAddress } from '#lib/server/mail/sender.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import { multiLineText, refusedForControl, singleLineText } from '#lib/server/text-input.ts';
import { PORTAL_CACHE_CONTROL } from '#lib/portal/cache.ts';
import type { RequestGroup } from '#lib/portal/request-groups.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

const PRIVATE = { 'cache-control': 'private, no-store' };

export const load: PageServerLoad = async ({ locals, request, setHeaders, url }) => {
	// Not after a POST: the action has already set this header, and setting it twice throws.
	if (request.method === 'GET' || request.method === 'HEAD') {
		setHeaders({ 'cache-control': PORTAL_CACHE_CONTROL });
	}

	const db = getDb();
	const config = getConfig();
	const [requestable, listed, responseDays, refuses, grantDays] = await Promise.all([
		requestableDocuments(db, locals.locale),
		listPortalDocuments(db, { locale: locals.locale, defaultLocale: config.defaultLocale }),
		responseTimeDays(db),
		refusesPersonalEmail(db),
		defaultGrantDays(db, config.accessGrantDefaultDays)
	]);

	// `requestableDocuments` is what `submitRequest` accepts; `listed` only lends order and titles.
	const byId = new Map(requestable.map((doc) => [doc.id, doc]));
	const groups: RequestGroup[] = listed
		.map((category) => ({
			id: category.id,
			name: category.name,
			lang: category.isNameFallback ? category.nameLocale : null,
			documents: category.documents
				.filter((doc) => byId.has(doc.id))
				.map((doc) => ({
					id: doc.id,
					slug: doc.slug,
					title: doc.title,
					summary: doc.summary,
					tier: doc.tier
				}))
		}))
		.filter((group) => group.documents.length > 0);
	const placed = new Set(groups.flatMap((group) => group.documents.map((doc) => doc.id)));
	const unplaced = requestable.filter((doc) => !placed.has(doc.id));
	if (unplaced.length > 0) {
		groups.push({
			id: 'other',
			name: null,
			lang: null,
			documents: unplaced.map((doc) => ({
				id: doc.id,
				slug: doc.slug,
				title: doc.title,
				summary: null,
				tier: doc.requiresAgreement ? ('nda' as const) : ('request' as const)
			}))
		});
	}

	const asked = url.searchParams.getAll('document');
	const preselected = asked.length === 1 && byId.has(asked[0]!) ? asked[0]! : null;

	return {
		resume: url.searchParams.get('resume') === '1',
		groups,
		preselected,
		linkTtlMinutes: config.magicLinkTtlMinutes,
		grantDays,
		responseDays,
		refusesPersonalEmail: refuses,
		senderAddress: senderAddress(config.mail)
	};
};

type RequestEcho = {
	documents: string[];
	everything: boolean;
	email: string;
	name: string;
	company: string;
	justification: string;
};
type RequestFailure = { field: string; control?: true } & RequestEcho;
type ResumeFailure = { resumeField: string };

const uuid = z.string().uuid();

const schema = z.object({
	// 254 is the longest address SMTP accepts.
	email: z.string().trim().toLowerCase().max(254).email(),
	// The watermark prints these on every page.
	name: singleLineText().trim().min(1).max(200),
	company: singleLineText().trim().min(1).max(200),
	justification: multiLineText().trim().max(2000).optional()
});

export const actions: Actions = {
	request: async (event) => {
		// First, because every answer from here on names what was typed.
		event.setHeaders(PRIVATE);

		const form = await readForm(event.request);
		const parsed = schema.safeParse({
			email: form.get('email'),
			name: form.get('name'),
			company: form.get('company'),
			justification: String(form.get('justification') ?? '').trim() || undefined
		});

		const documentIds = form
			.getAll('documents')
			.map(String)
			.filter((value) => uuid.safeParse(value).success);
		const tiers: string[] = form.get('everything') === 'on' ? [...PHASE_TIERS] : [];

		const echo: RequestEcho = {
			documents: documentIds,
			everything: tiers.length > 0,
			email: String(form.get('email') ?? ''),
			name: String(form.get('name') ?? ''),
			company: String(form.get('company') ?? ''),
			justification: String(form.get('justification') ?? '')
		};

		if (!parsed.success) {
			return fail<RequestFailure>(400, {
				field: String(parsed.error.issues[0]?.path[0] ?? 'email'),
				...(refusedForControl(parsed.error) ? { control: true as const } : {}),
				...echo
			});
		}

		// Before the limiters: forgetting to tick a box must not use up a try.
		if (documentIds.length === 0 && tiers.length === 0) {
			return fail<RequestFailure>(400, { field: 'scope', ...echo });
		}

		const db = getDb();
		const config = getConfig();
		const ip = clientIp(event);

		// By email, so nobody is mail-bombed; by client address, so one client cannot try many.
		for (const key of [
			rateLimitKey('request:email', parsed.data.email),
			rateLimitKey('request:ip', limiterAddress(ip))
		]) {
			const limited = await consumeRateLimit(db, { key, limit: 5, windowSeconds: 3600 });
			if (!limited.allowed) return fail<RequestFailure>(429, { field: 'throttled', ...echo });
		}

		// After the limiters, so posting this in a loop still spends the budget.
		if (!(await hasGatedDocuments(db))) {
			return fail<RequestFailure>(409, { field: 'none', ...echo });
		}

		try {
			const { requestId, magicLinkToken } = await submitRequest(db, {
				email: parsed.data.email,
				name: parsed.data.name,
				company: parsed.data.company,
				justification: parsed.data.justification ?? null,
				documentIds,
				tiers,
				locale: event.locals.locale,
				linkTtlMinutes: config.magicLinkTtlMinutes
			});

			const url = magicLinkUrl(config.baseUrl, event.locals.locale, {
				token: magicLinkToken,
				purpose: 'verify_request'
			});

			await enqueueEmail(db, {
				to: parsed.data.email,
				template: 'verify_request',
				locale: event.locals.locale,
				payload: { url, linkTtlMinutes: config.magicLinkTtlMinutes }
			});

			await recordEvent(db, {
				// Not `requester`: nobody has proven they control that address yet.
				actor: { type: 'system', id: null },
				action: 'access_request.submitted',
				subjectType: 'access_request',
				subjectId: requestId,
				ip: ip ?? undefined,
				ua: event.request.headers.get('user-agent') ?? undefined,
				meta: {
					documentCount: documentIds.length,
					tiers
				}
			});
		} catch (cause) {
			if (!(cause instanceof RequestRejected)) throw cause;
			// A rejected scope looks like success, or a caller could probe which documents exist.
		}

		return { submitted: true, email: parsed.data.email };
	},

	/** The answer is the same whether or not the address is known. */
	resume: async (event) => {
		event.setHeaders(PRIVATE);

		const form = await readForm(event.request);
		const parsed = z
			.object({ email: z.string().trim().toLowerCase().email() })
			.safeParse({ email: form.get('email') });

		if (!parsed.success) return fail<ResumeFailure>(400, { resumeField: 'email' });

		const db = getDb();
		const config = getConfig();
		const ip = clientIp(event);

		// Its own buckets, charged before the lookup, so an unknown address costs what a known one
		// does.
		for (const key of [
			rateLimitKey('signin:email', parsed.data.email),
			rateLimitKey('signin:ip', limiterAddress(ip))
		]) {
			const limited = await consumeRateLimit(db, { key, limit: 5, windowSeconds: 3600 });
			if (!limited.allowed) return fail<ResumeFailure>(429, { resumeField: 'throttled' });
		}

		const issued = await requestSignInLink(db, {
			email: parsed.data.email,
			ttlMinutes: config.magicLinkTtlMinutes,
			ip,
			ua: event.request.headers.get('user-agent')
		});

		if (issued) {
			const url = magicLinkUrl(config.baseUrl, issued.locale, {
				token: issued.token,
				purpose: 'sign_in'
			});

			await enqueueEmail(db, {
				to: parsed.data.email,
				template: 'sign_in',
				locale: issued.locale,
				payload: { url, linkTtlMinutes: config.magicLinkTtlMinutes }
			});
		}

		return { resumed: true, email: parsed.data.email };
	}
};
