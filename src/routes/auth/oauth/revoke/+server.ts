import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { revokeByToken } from '#lib/server/oauth/tokens.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

/**
 * RFC 7009 revocation. Any token of a grant ends the whole grant: an agent
 * that disconnects is done acting for its person. A service principal's
 * token ends alone; its credential is the operator's to revoke. 200 for an unknown or
 * already revoked token as for a live one, so the answer says nothing about
 * which tokens exist.
 */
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
		// A 200 tells the client its token is revoked and may be forgotten. When
		// the revocation could not be made that is false, and the token is one
		// nobody will revoke again: 503 has the client try later (RFC 7009
		// §2.2.1). The message only, as `handleError` logs.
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
