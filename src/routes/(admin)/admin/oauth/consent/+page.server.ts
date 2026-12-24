import { createHmac } from 'node:crypto';
import { error, redirect } from '@sveltejs/kit';
import { recordEvent } from '#lib/server/audit/index.ts';
import { SESSION_COOKIE } from '#lib/server/auth/session.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { safeEqual } from '#lib/server/crypto/token.ts';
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

// Binds the form to the session, to the exact request shown and to the role the person read.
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
	return safeEqual(consentToken(session, request, role), presented);
}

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

// The layout's guard does not cover this file: a load runs beside its layout's, an action before it.
// Without this, a caller with no session could make the server fetch any client host.
function requireStaff(locals: App.Locals, url: URL): NonNullable<App.Locals['staff']> {
	if (!locals.staff) {
		redirect(303, `/auth/sso/login?returnTo=${encodeURIComponent(url.pathname + url.search)}`);
	}
	return locals.staff;
}

export const load: PageServerLoad = async ({ url, cookies, locals }) => {
	const staff = requireStaff(locals, url);
	// The page a POST renders has SvelteKit's `/approve` key in its URL; it is not part of the request.
	const params = new URLSearchParams(url.search);
	for (const key of [...params.keys()]) if (key.startsWith('/')) params.delete(key);
	const request = params.toString();
	const result = await validated(request);
	if ('location' in result) redirect(303, result.location, { external: true });
	const authorize = result.ok;
	return {
		clientHost: authorize.client.host,
		clientName: authorize.client.name ?? authorize.client.host,
		homepage: authorize.client.homepage,
		clientIdUrl: authorize.client.clientIdUrl,
		redirectUri: authorize.redirectUri,
		redirectHost: new URL(authorize.redirectUri).host,
		resource: authorize.resource.endsWith('/api/v2') ? ('api' as const) : ('mcp' as const),
		role: staff.role,
		signInDays: getConfig().mcp.agentSignInMaxAgeDays,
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

// The CSP's `form-action 'self'` also blocks a redirect that follows a form POST, so the actions
// return the location and the page sends the person there with a meta refresh.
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
			if (cause instanceof ConnectionBlocked) return { blocked: true };
			if (cause instanceof AuthorizeError) error(400, `${cause.code}: ${cause.description}`);
			throw cause;
		}
		if (code === null)
			error(403, {
				message: 'You no longer have access to this console.',
				code: 'account-disabled'
			});
		return { location: redirectWith(authorize.redirectUri, { code }, authorize.state) };
	},

	deny: async (event) => {
		const result = await decide(event);
		if ('location' in result) return { location: result.location };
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
