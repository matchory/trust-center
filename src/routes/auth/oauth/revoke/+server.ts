import { getDb } from '#lib/server/db/instance.ts';
import { faultFields } from '#lib/server/fault.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { OAuthError } from '#lib/server/oauth/errors.ts';
import {
	authenticateRegisteredClient,
	claimedClientId,
	isRegisteredClientId
} from '#lib/server/oauth/registered.ts';
import { invalidClient, NO_STORE } from '#lib/server/oauth/responses.ts';
import { revokeByToken } from '#lib/server/oauth/tokens.ts';
import type { RequestHandler } from './$types';

/** 200 for an unknown token too, so the answer never says which tokens exist (RFC 7009). */
export const POST: RequestHandler = async (event) => {
	const { request } = event;
	let form = new FormData();
	try {
		form = await request.formData();
	} catch {
		// Answered below, like a form that names no token.
	}
	const field = (name: string) => {
		const value = form.get(name);
		return typeof value === 'string' && value !== '' ? value : null;
	};
	const token = field('token');
	if (token === null) {
		return Response.json(
			{ error: 'invalid_request', error_description: 'token is required, in a form body' },
			{ status: 400, headers: NO_STORE }
		);
	}

	const authorization = request.headers.get('authorization');
	const presented = {
		clientId: field('client_id'),
		authorization,
		clientSecret: field('client_secret')
	};
	const claimed = claimedClientId(presented);
	try {
		const proven =
			claimed !== null && isRegisteredClientId(claimed)
				? await authenticateRegisteredClient(getDb(), presented)
				: null;
		await revokeByToken(
			getDb(),
			token,
			{
				ip: clientIp(event) ?? undefined,
				ua: request.headers.get('user-agent') ?? undefined
			},
			proven
		);
	} catch (cause) {
		if (cause instanceof OAuthError) {
			if (cause.code === 'invalid_client') return invalidClient(authorization);
			return Response.json(
				{ error: cause.code, error_description: cause.description },
				{ status: 400, headers: NO_STORE }
			);
		}
		// A 200 would have the client forget a token that still works (RFC 7009 §2.2.1).
		console.error(
			JSON.stringify({
				level: 'error',
				scope: 'oauth',
				route: '/auth/oauth/revoke',
				...faultFields(cause)
			})
		);
		return new Response(null, { status: 503, headers: { ...NO_STORE, 'retry-after': '5' } });
	}
	return new Response(null, { status: 200, headers: NO_STORE });
};
