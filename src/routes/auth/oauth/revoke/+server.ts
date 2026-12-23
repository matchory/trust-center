import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { revokeByToken } from '#lib/server/oauth/tokens.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

/** 200 for an unknown token too, so the answer never says which tokens exist (RFC 7009). */
export const POST: RequestHandler = async (event) => {
	const { request } = event;
	let token: FormDataEntryValue | null = null;
	try {
		token = (await request.formData()).get('token');
	} catch {
		// A malformed body revokes nothing and is answered like any other.
	}
	if (typeof token !== 'string' || token === '') {
		return new Response(null, { status: 200, headers: NO_STORE });
	}

	try {
		await revokeByToken(getDb(), token, {
			ip: clientIp(event) ?? undefined,
			ua: request.headers.get('user-agent') ?? undefined
		});
	} catch (cause) {
		// A 200 would have the client forget a token that still works (RFC 7009 §2.2.1).
		console.error(
			JSON.stringify({
				level: 'error',
				scope: 'oauth',
				route: '/auth/oauth/revoke',
				message: cause instanceof Error ? cause.message : String(cause)
			})
		);
		return new Response(null, { status: 503, headers: { ...NO_STORE, 'retry-after': '5' } });
	}
	return new Response(null, { status: 200, headers: NO_STORE });
};
