import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';

export const INVITE_TOKEN_SECONDS = 60 * 60;

function mac(session: string, staffId: string, nonce: string, issuedAt: number): string {
	return createHmac('sha256', session)
		.update(`invite-form:${staffId}:${nonce}:${issuedAt}`)
		.digest('base64url');
}

export function mintInviteToken(session: string, staffId: string, issuedAt = Date.now()): string {
	const nonce = randomBytes(16).toString('base64url');
	return `${nonce}.${issuedAt}.${mac(session, staffId, nonce, issuedAt)}`;
}

/** Does not say whether the token was already spent. */
export function inviteTokenValid(
	session: string | undefined,
	staffId: string,
	token: string,
	now = Date.now()
): boolean {
	if (!session) return false;
	const [nonce, issued, presented, extra] = token.split('.');
	if (!nonce || !issued || !presented || extra !== undefined) return false;

	const issuedAt = Number(issued);
	if (!Number.isSafeInteger(issuedAt)) return false;
	if (issuedAt > now || now - issuedAt > INVITE_TOKEN_SECONDS * 1000) return false;

	const expected = Buffer.from(mac(session, staffId, nonce, issuedAt));
	const given = Buffer.from(presented);
	return expected.length === given.length && timingSafeEqual(expected, given);
}

/** The window starts at the first spend, after minting, so it outlasts the token itself. */
export async function spendInviteToken(db: Db, token: string): Promise<boolean> {
	const spent = await consumeRateLimit(db, {
		key: rateLimitKey('invite-form', token),
		limit: 1,
		windowSeconds: INVITE_TOKEN_SECONDS
	});
	return spent.allowed;
}
