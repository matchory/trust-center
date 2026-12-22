import { fail } from '@sveltejs/kit';
import { z } from 'zod';
import { localizePath } from '#lib/i18n/locale.ts';
import { defaultGrantDays } from '#lib/server/access/grants.ts';
import { refusesPersonalEmail, responseTimeDays } from '#lib/server/access/portal-settings.ts';
import {
	RequestRejected,
	requestableDocuments,
	submitRequest
} from '#lib/server/access/requests.ts';
import { PHASE_TIERS } from '#lib/server/access/scope.ts';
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

/** Answers that carry what a visitor typed, their address included. */
const PRIVATE = { 'cache-control': 'private, no-store' };

export const load: PageServerLoad = async ({ locals, request, setHeaders, url }) => {
	// The form itself is public and identical for everyone, but it must not be
	// indexed: it is a submission surface, not content. `?document=` makes it
	// vary by URL, which a shared cache already keys on, so the header stays.
	// Only for a GET: after a native POST this load renders the action's answer,
	// and the action has already marked that private — Kit refuses a header set
	// twice.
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

	// `requestableDocuments` decides what may be asked for, exactly the set
	// `submitRequest` accepts; the documents page's read model only lends its
	// categories, its order, its fallback-aware titles and the summaries. A requestable document
	// that page omits (no title in either locale) still has to be choosable, so
	// it follows at the end under the slug `requestableDocuments` falls back to.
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

	// A link from the documents page names one document. Anything else — a
	// public document, an unknown id, garbage, the parameter twice — is ignored
	// without a word, and nothing from the URL is echoed into the page.
	const asked = url.searchParams.getAll('document');
	const preselected = asked.length === 1 && byId.has(asked[0]!) ? asked[0]! : null;

	return {
		// Set by the /access layout's redirect, and by nothing else. It decides
		// only which of the two forms leads — a first-time visitor must not be
		// told their session expired, because they never had one.
		resume: url.searchParams.get('resume') === '1',
		groups,
		preselected,
		// Every duration on the page comes from here, so none is a promise the
		// deployment has not configured (spec §6.9). The link lifetime is the
		// value both actions hand to the links they issue.
		linkTtlMinutes: config.magicLinkTtlMinutes,
		grantDays,
		responseDays,
		refusesPersonalEmail: refuses,
		// Deployment configuration only, never anything about the visitor, so the
		// response stays the same for every address.
		senderAddress: senderAddress(config.mail)
	};
};

/**
 * What the visitor typed, returned with every refusal so the page is redrawn
 * as they left it — without script the page is rebuilt from this alone. Only
 * ids are echoed for the documents, and the page draws only those it lists.
 */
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
	// 254 is the longest address a mail server accepts in a path; nothing
	// longer can receive the link, and the domain behind it is matched against
	// rules and facts.
	email: z.string().trim().toLowerCase().max(254).email(),
	// Bounded because the watermark prints them on every page of every gated download.
	name: singleLineText().trim().min(1).max(200),
	company: singleLineText().trim().min(1).max(200),
	justification: multiLineText().trim().max(2000).optional()
});

export const actions: Actions = {
	request: async (event) => {
		// Before anything can return: every answer from here names what was typed.
		event.setHeaders(PRIVATE);

		const form = await readForm(event.request);
		const parsed = schema.safeParse({
			email: form.get('email'),
			name: form.get('name'),
			company: form.get('company'),
			justification: String(form.get('justification') ?? '').trim() || undefined
		});

		// A value that is not even a uuid would reach the uuid column and fail as
		// a 500 on a public page. Dropped here; `submitRequest` stays the
		// authority on which well-formed ids may be asked for.
		const documentIds = form
			.getAll('documents')
			.map(String)
			.filter((value) => uuid.safeParse(value).success);
		// "Everything available to my company" is the blanket the form used to
		// offer as one checkbox per tier, so it maps to exactly those tiers and
		// `submitRequest` receives the shape it always has.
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

		// An empty scope is the visitor's own mistake — nothing chosen — and says
		// nothing about any address or document, so it is the one refusal
		// answered on the form. Before the limiters: a visitor who forgot to tick
		// a box has not used up one of their five tries by finding out.
		if (documentIds.length === 0 && tiers.length === 0) {
			return fail<RequestFailure>(400, { field: 'scope', ...echo });
		}

		const db = getDb();
		const config = getConfig();
		const ip = clientIp(event);

		// Two limiters, deliberately. The email limiter stops one address being
		// mail-bombed; the address limiter stops one client enumerating many. A
		// missing client address must not disable the limiter, so a null ip falls
		// back to a shared bucket rather than skipping the check.
		for (const key of [
			rateLimitKey('request:email', parsed.data.email),
			rateLimitKey('request:ip', limiterAddress(ip))
		]) {
			const limited = await consumeRateLimit(db, { key, limit: 5, windowSeconds: 3600 });
			if (!limited.allowed) return fail<RequestFailure>(429, { field: 'throttled', ...echo });
		}

		// The page offers no form while nothing gated is published; a request
		// posted anyway would be filed, confirmed and approved for nothing. After
		// the limiters, so a client posting it in a loop still spends its budget.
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

			const url = `${config.baseUrl}${localizePath(
				`/access/verify?token=${encodeURIComponent(magicLinkToken)}&purpose=confirm`,
				event.locals.locale
			)}`;

			await enqueueEmail(db, {
				to: parsed.data.email,
				template: 'verify_request',
				locale: event.locals.locale,
				// The lifetime the link was just issued with, so the mail states it.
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
				// No email, name, or company: spec §10 confines requester personal
				// data to ip, ua, and actor_id. The row itself holds the submission.
				meta: {
					documentCount: documentIds.length,
					tiers
				}
			});
		} catch (cause) {
			if (!(cause instanceof RequestRejected)) throw cause;
			// A rejected scope must not be distinguishable from success: a
			// caller probing for which document ids exist learns nothing either way.
		}

		// Always the same result, always the same shape. This is spec §9.1's
		// enumeration resistance: known email, unknown email, rejected scope, and
		// accepted scope all end here. The address is the visitor's own input,
		// returned so the page can name it; it is never looked up.
		return { submitted: true, email: parsed.data.email };
	},

	/**
	 * Spec §9.9's return visit: a requester whose session lapsed asks for a new
	 * sign-in link rather than filing a request they have already filed.
	 *
	 * The response is `{ resumed: true }` for every outcome — known address,
	 * unknown address, revoked grant — because this is the second public surface
	 * that takes an address from an anonymous caller, and §9.1's enumeration
	 * resistance has to hold on both. `requestSignInLink` answers null for an
	 * address it does not know, writing no row and recording no event, so there
	 * is nothing to observe afterwards either.
	 */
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

		// Its own buckets, not the request form's: one address should not be able
		// to exhaust the other surface's budget, and the two limits answer
		// different questions. Same shape otherwise — the address limiter stops
		// one client enumerating many addresses, the email limiter stops one
		// address being mail-bombed, and a missing client address falls back to a
		// shared bucket rather than disabling the check.
		//
		// Charged before the lookup, so an unknown address costs a caller exactly
		// what a known one does.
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
			const url = `${config.baseUrl}${localizePath(
				`/access/verify?token=${encodeURIComponent(issued.token)}`,
				issued.locale
			)}`;

			await enqueueEmail(db, {
				to: parsed.data.email,
				template: 'sign_in',
				// The requester's stored locale, not the one browsing: it is the
				// language they last identified themselves in, and it is what the
				// approval and expiry mails already use.
				locale: issued.locale,
				payload: { url, linkTtlMinutes: config.magicLinkTtlMinutes }
			});
		}

		// Always the same result, always the same shape; the address is the one
		// typed, echoed rather than looked up.
		return { resumed: true, email: parsed.data.email };
	}
};
