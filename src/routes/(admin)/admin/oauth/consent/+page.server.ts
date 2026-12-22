import { createHmac, timingSafeEqual } from 'node:crypto';
import { error, redirect } from '@sveltejs/kit';
import { recordEvent } from '#lib/server/audit/index.ts';
import { SESSION_COOKIE } from '#lib/server/auth/session.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { connectionBlocked } from '#lib/server/oauth/grants.ts';
import {
	approveAuthorization,
	AuthorizeError,
	ConnectionBlocked,
	redirectWith,
	validateAuthorizeRequest
} from '#lib/server/oauth/authorize.ts';
import type { Actions, PageServerLoad } from './$types';

/**
 * Binds the consent form to the person's session, to the exact request it
 * shows and to the role it says the agent will act with: an HMAC of both,
 * keyed by the session cookie. A form forged elsewhere, one whose request was
 * edited after it was shown, or one shown before the person's role changed
 * does not carry a matching token (operations spec §Identity and OAuth), so
 * the role a grant records is the one the person read.
 */
function consentToken(session: string, request: string, role: string): string {
	return createHmac('sha256', session)
		.update(`oauth-consent:${role}:${request}`)
		.digest('base64url');
}

function tokenMatches(
	session: string | undefined,
	request: string,
	role: string,
	presented: string
): boolean {
	if (!session) return false;
	const expected = Buffer.from(consentToken(session, request, role));
	const given = Buffer.from(presented);
	return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * The request as `validateAuthorizeRequest` reads it, refusing as the endpoint
 * does. A refusal to the client's redirect is returned rather than thrown, so
 * each caller can send it the way its response allows (see the actions).
 */
async function validated(
	query: string
): Promise<{ ok: Awaited<ReturnType<typeof validateAuthorizeRequest>> } | { location: string }> {
	try {
		return { ok: await validateAuthorizeRequest(getDb(), new URLSearchParams(query)) };
	} catch (cause) {
		if (!(cause instanceof AuthorizeError)) throw cause;
		if (cause.redirect) return { location: cause.redirect };
		error(400, `${cause.code}: ${cause.description}`);
	}
}

/**
 * The layout's guard, repeated here because it does not cover this file: a
 * page's load runs beside its layout's, not after it, and an action runs
 * before either. Without it a caller with no session has this server look a
 * host up, fetch its document and store a client, as often as they ask.
 */
function requireStaff(locals: App.Locals, url: URL): NonNullable<App.Locals['staff']> {
	if (!locals.staff) {
		redirect(303, `/auth/sso/login?returnTo=${encodeURIComponent(url.pathname + url.search)}`);
	}
	return locals.staff;
}

export const load: PageServerLoad = async ({ url, cookies, locals }) => {
	const staff = requireStaff(locals, url);
	// The action URL repeats the request (`?<request>&/approve`), so the page a
	// POST renders still has it; SvelteKit's `/approve` key is not part of it.
	const params = new URLSearchParams(url.search);
	for (const key of [...params.keys()]) if (key.startsWith('/')) params.delete(key);
	const request = params.toString();
	const result = await validated(request);
	// A GET navigation may redirect anywhere; only a form's answer is bound by
	// `form-action`.
	if ('location' in result) redirect(303, result.location, { external: true });
	const authorize = result.ok;
	return {
		clientHost: authorize.client.host,
		// The client as its document declares itself, cleaned in `clients.ts`;
		// what it cannot choose, where approving sends the person and the
		// client's own address, is shown beneath in full.
		clientName: authorize.client.name ?? authorize.client.host,
		homepage: authorize.client.homepage,
		clientIdUrl: authorize.client.clientIdUrl,
		redirectUri: authorize.redirectUri,
		redirectHost: new URL(authorize.redirectUri).host,
		// A grant is for one resource; the person should know which they open.
		resource: authorize.resource.endsWith('/api/v2') ? ('api' as const) : ('mcp' as const),
		role: staff.role,
		// The consent says when the connection ends, and the sign-in window is one way.
		signInDays: getConfig().mcp.agentSignInMaxAgeDays,
		// Said before the person decides, rather than refused after they allow;
		// the approval checks again under the person's lock.
		blocked: await connectionBlocked(getDb(), {
			staffId: staff.id,
			clientId: authorize.client.id
		}),
		request,
		token: consentToken(cookies.get(SESSION_COOKIE) ?? '', request, staff.role)
	};
};

async function decide(event: Parameters<Actions[string]>[0]) {
	const staff = requireStaff(event.locals, event.url);
	const form = await readForm(event.request);
	const request = String(form.get('request') ?? '');
	const presented = String(form.get('token') ?? '');
	if (!tokenMatches(event.cookies.get(SESSION_COOKIE), request, staff.role, presented)) {
		error(403, {
			message: 'This consent form was not issued to you. Start again from your agent.',
			code: 'consent-not-yours'
		});
	}
	return validated(request);
}

/**
 * Both answers go back to the client, on another origin. The CSP's
 * `form-action 'self'` applies to the redirect that follows a form POST, and a
 * second policy can only narrow it, never widen it for this page; so the
 * action returns the location and the page sends the person there with a
 * meta refresh, which `form-action` does not govern, and a link beside it.
 */
export const actions: Actions = {
	approve: async (event) => {
		const result = await decide(event);
		if ('location' in result) return { location: result.location };
		const authorize = result.ok;
		let code: string | null;
		try {
			code = await approveAuthorization(getDb(), authorize, {
				staffId: event.locals.staff!.id,
				role: event.locals.staff!.role,
				ip: clientIp(event) ?? undefined
			});
		} catch (cause) {
			// Blocked after this page was read: the page says so in place of the form.
			if (cause instanceof ConnectionBlocked) return { blocked: true };
			throw cause;
		}
		// Disabled after this page's session was read: nobody left to act for.
		if (code === null)
			error(403, { message: 'Your account has been disabled.', code: 'account-disabled' });
		return { location: redirectWith(authorize.redirectUri, { code }, authorize.state) };
	},

	deny: async (event) => {
		const result = await decide(event);
		if ('location' in result) return { location: result.location };
		// A refusal is a decision about who may act for this person, as much as
		// the consent is: recorded as theirs, with no grant to point at.
		await recordEvent(getDb(), {
			action: 'oauth_grant.denied',
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: 'oauth_grant',
			ip: clientIp(event) ?? undefined,
			meta: { clientHost: result.ok.client.host, resource: result.ok.resource }
		});
		return {
			location: redirectWith(
				result.ok.redirectUri,
				{ error: 'access_denied', error_description: 'the person declined' },
				result.ok.state
			)
		};
	}
};
