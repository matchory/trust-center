import { getDb } from '#lib/server/db/instance.ts';
import { revokeByToken } from '#lib/server/oauth/tokens.ts';
import type { RequestHandler } from './$types';

/**
 * RFC 7009 revocation. Any token of a grant ends the whole grant: an agent
 * that disconnects is done acting for its person. Always 200, an unknown or
 * already revoked token included, so the answer says nothing about which
 * tokens exist.
 */
export const POST: RequestHandler = async ({ request }) => {
	try {
		const token = (await request.formData()).get('token');
		if (typeof token === 'string' && token !== '') await revokeByToken(getDb(), token);
	} catch {
		// A malformed body revokes nothing and is answered like any other.
	}
	return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
};
