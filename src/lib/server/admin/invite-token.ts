import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';

/**
 * How long an invitation form can be sent after the page minted its token. An
 * hour is far longer than filling the form in takes, and it bounds how long a
 * spent token has to be remembered (see `spendInviteToken`).
 */
export const INVITE_TOKEN_SECONDS = 60 * 60;

function mac(session: string, staffId: string, nonce: string, issuedAt: number): string {
	return createHmac('sha256', session)
		.update(`invite-form:${staffId}:${nonce}:${issuedAt}`)
		.digest('base64url');
}

/**
 * A one-time token for one rendering of the invitation form: a random nonce and
 * the time it was minted, bound by an HMAC keyed with the staff session's cookie
 * to that session and that staff member, the way the consent form binds its
 * token. The server keeps nothing for a token until it is spent.
 */
export function mintInviteToken(session: string, staffId: string, issuedAt = Date.now()): string {
	const nonce = randomBytes(16).toString('base64url');
	return `${nonce}.${issuedAt}.${mac(session, staffId, nonce, issuedAt)}`;
}

/**
 * Whether the token is one this session minted for this staff member within the
 * last hour. Says nothing about whether it was spent.
 */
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

/**
 * Spends a valid token: true exactly once per token, across replicas.
 *
 * A limit of one over the token's lifetime is a one-time token, and the rate
 * limiter's single upsert is what makes "once" atomic. Its window starts at the
 * first spend, which is after the token was minted, so it outlasts the token's
 * hour; the retention sweep keeps a counter for a day, longer still. A spent
 * token is therefore refused for as long as it would otherwise be accepted.
 */
export async function spendInviteToken(db: Db, token: string): Promise<boolean> {
	const spent = await consumeRateLimit(db, {
		key: rateLimitKey('invite-form', token),
		limit: 1,
		windowSeconds: INVITE_TOKEN_SECONDS
	});
	return spent.allowed;
}
