import { createHash, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { decodeJwt, importJWK, jwtVerify, type JWK, type JWTPayload } from 'jose';
import { isScope, type Scope } from '../../scopes';
import type { Db } from '../db';
import { limiterAddress } from '../http/client-ip';
import { oauthAssertionJti, servicePrincipal, servicePrincipalCredential } from '../db/schema';
import { MAX_ASSERTION_LENGTH } from '../oauth/assertion';
import { OAuthError } from '../oauth/errors';
import { consumeRateLimit, rateLimitKey, refundRateLimit } from '../ratelimit';

export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

/** What the token endpoint read from the request, each `null` when absent. */
export interface ClientAuthInput {
	authorization: string | null;
	clientId: string | null;
	clientSecret: string | null;
	clientAssertionType: string | null;
	clientAssertion: string | null;
	ip?: string;
}

export interface AuthenticatedClient {
	principalId: string;
	clientId: string;
	credentialId: string;
	scopes: Scope[];
}

/** Seconds of clock skew allowed, as `oauth/assertion.ts` allows. */
const SKEW_S = 60;
/** How far ahead an assertion's `exp` may be: a client mints one per request. */
const MAX_LIFETIME_S = 300;

/**
 * Per claimed client id and per address. Ten guesses in five minutes is far
 * past what a client that holds its credential needs, as a success is given
 * back; a refusal for either reason is the same `invalid_client`.
 */
const LIMIT = 10;
const WINDOW_S = 300;

/**
 * Every description is for the log only: the caller answers every
 * `invalid_client` with the same body, so a client cannot tell an unknown id
 * from a wrong secret or a throttled one. None quotes a secret, an assertion
 * or a claim.
 */
function refuse(description: string): never {
	throw new OAuthError('invalid_client', description);
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();

/** RFC 6749 §2.3.1: both halves are form-urlencoded before they are joined. */
function formDecode(value: string): string | null {
	try {
		return decodeURIComponent(value.replace(/\+/g, ' '));
	} catch {
		return null;
	}
}

function parseBasic(header: string): { clientId: string; secret: string } | null {
	const encoded = header.slice('Basic '.length).trim();
	// `Buffer.from` skips what is not base64 rather than refusing it.
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
	const decoded = Buffer.from(encoded, 'base64').toString('utf8');
	const colon = decoded.indexOf(':');
	if (colon < 0) return null;
	const clientId = formDecode(decoded.slice(0, colon));
	const secret = formDecode(decoded.slice(colon + 1));

	return clientId === null || secret === null ? null : { clientId, secret };
}

type Method =
	| { kind: 'secret'; clientId: string | null; secret: string | null }
	| { kind: 'key'; claimedIss: string | null; assertion: string | null };

/**
 * Which method the request uses, decided by what is present. More than one is
 * refused (RFC 6749 §2.3) rather than settled by whichever is read first: a
 * request carrying two must not authenticate by the weaker of them.
 */
function methodOf(input: ClientAuthInput): Method {
	const hasBasic = input.authorization !== null && /^basic /i.test(input.authorization);
	const hasBody = input.clientSecret !== null;
	const hasAssertion = input.clientAssertionType !== null || input.clientAssertion !== null;
	const present = [hasBasic, hasBody, hasAssertion].filter(Boolean).length;
	if (present > 1) throw new OAuthError('invalid_request', 'more than one client authentication');
	if (present === 0) throw new OAuthError('invalid_request', 'no client authentication');

	if (hasBasic) {
		const parsed = parseBasic(input.authorization!);
		if (!parsed) return { kind: 'secret', clientId: null, secret: null };
		// A body `client_id` alongside Basic must name the same client.
		if (input.clientId !== null && input.clientId !== parsed.clientId) {
			return { kind: 'secret', clientId: parsed.clientId, secret: null };
		}

		return { kind: 'secret', clientId: parsed.clientId, secret: parsed.secret };
	}
	if (hasBody) return { kind: 'secret', clientId: input.clientId, secret: input.clientSecret };

	const assertion =
		input.clientAssertionType === CLIENT_ASSERTION_TYPE &&
		input.clientAssertion !== null &&
		input.clientAssertion.length <= MAX_ASSERTION_LENGTH
			? input.clientAssertion
			: null;
	let claimedIss: string | null = null;
	if (assertion !== null) {
		try {
			const iss = decodeJwt(assertion).iss;
			claimedIss = typeof iss === 'string' && iss !== '' ? iss : null;
		} catch {
			// Not a JWT: refused below, after the address has been counted.
		}
	}

	return { kind: 'key', claimedIss, assertion };
}

/**
 * One unit from each bucket the attempt counts against (see the caller), all
 * spent before anything is looked up, so a guess costs the same whether the
 * client exists or not. All are spent even when one already refuses, so
 * the address cannot dodge its own count by naming a throttled client.
 */
async function consume(db: Db, keys: string[]): Promise<void> {
	const results = await Promise.all(
		keys.map((key) => consumeRateLimit(db, { key, limit: LIMIT, windowSeconds: WINDOW_S }))
	);
	if (results.some((result) => !result.allowed)) refuse('throttled');
}

/**
 * Authenticates a service principal at the token endpoint by a client secret
 * (Basic or body) or a `private_key_jwt` assertion (RFC 7523). Every step is in
 * this one function so no path skips the throttle, and an assertion's `jti` is
 * spent only once its signature and claims have passed.
 */
export async function authenticateClient(
	db: Db,
	input: ClientAuthInput,
	opts: { issuer: string; now?: Date }
): Promise<AuthenticatedClient> {
	const now = opts.now ?? new Date();
	const method = methodOf(input);

	const claimed = method.kind === 'secret' ? method.clientId : method.claimedIss;
	// The client bucket is for secrets only. It is what stops a secret being
	// guessed, and a signature cannot be guessed, so for an assertion it would
	// protect nothing and enable only a lockout: anyone who knows a client id
	// could send ten unsigned assertions naming it as `iss` every five minutes
	// and keep that client out for good. An assertion therefore spends only the
	// address's unit. A secret client stays open to the same lockout, from
	// anyone who knows its id; that is accepted, and the console recommends key
	// credentials for this reason.
	const keys: string[] = [];
	if (method.kind === 'secret' && claimed !== null && claimed !== '') {
		keys.push(rateLimitKey('sp-auth:client', claimed));
	}
	// Always counted: a request with no readable address shares one bucket
	// (`limiterAddress`), or an assertion, which spends no client unit, would be
	// throttled by nothing. An IPv6 address counts by its /64.
	keys.push(rateLimitKey('sp-auth:ip', limiterAddress(input.ip ?? null)));
	await consume(db, keys);

	if (method.kind === 'secret' && method.secret === null) refuse('malformed client secret');
	if (method.kind === 'key' && method.assertion === null) refuse('malformed client assertion');
	if (claimed === null || claimed === '') refuse('no client id');
	// A body `client_id` with an assertion must be the assertion's issuer.
	if (method.kind === 'key' && input.clientId !== null && input.clientId !== claimed) {
		refuse('client_id differs from the assertion issuer');
	}

	const [principal] = await db
		.select({
			id: servicePrincipal.id,
			disabledAt: servicePrincipal.disabledAt,
			scopes: servicePrincipal.scopes
		})
		.from(servicePrincipal)
		.where(eq(servicePrincipal.clientId, claimed));
	if (!principal) refuse('unknown client');
	if (principal.disabledAt) refuse('principal disabled');

	const credentials = await db
		.select({
			id: servicePrincipalCredential.id,
			secretHash: servicePrincipalCredential.secretHash,
			publicJwk: servicePrincipalCredential.publicJwk,
			alg: servicePrincipalCredential.alg
		})
		.from(servicePrincipalCredential)
		.where(
			and(
				eq(servicePrincipalCredential.principalId, principal.id),
				eq(servicePrincipalCredential.kind, method.kind),
				isNull(servicePrincipalCredential.revokedAt),
				or(
					isNull(servicePrincipalCredential.expiresAt),
					gt(servicePrincipalCredential.expiresAt, now)
				)
			)
		);

	const credentialId =
		method.kind === 'secret'
			? matchSecret(method.secret!, credentials)
			: await verifyAssertion(db, method.assertion!, claimed, credentials, opts.issuer, now);

	await Promise.all(
		keys.map((key) => refundRateLimit(db, { key, windowSeconds: WINDOW_S, cost: 1 }))
	);
	// Coarsened to five minutes, as `api_token.last_used_at` is, in one
	// statement with the window in the predicate.
	await db
		.update(servicePrincipalCredential)
		.set({ lastUsedAt: sql`now()` })
		.where(
			and(
				eq(servicePrincipalCredential.id, credentialId),
				or(
					isNull(servicePrincipalCredential.lastUsedAt),
					lt(servicePrincipalCredential.lastUsedAt, sql`now() - interval '5 minutes'`)
				)
			)
		);

	return {
		principalId: principal.id,
		clientId: claimed,
		credentialId,
		scopes: principal.scopes.filter(isScope)
	};
}

/**
 * Every live secret is compared, in constant time on equal-length digests,
 * with no early return: which of two credentials matched, or that none did,
 * takes the same time.
 */
function matchSecret(secret: string, credentials: { id: string; secretHash: string | null }[]) {
	const presented = sha256(secret);
	let matched: string | null = null;
	for (const credential of credentials) {
		if (credential.secretHash === null) continue;
		const stored = Buffer.from(credential.secretHash, 'hex');
		if (stored.length === presented.length && timingSafeEqual(stored, presented)) {
			matched = credential.id;
		}
	}
	if (matched === null) refuse('client secret does not match');

	return matched;
}

async function verifyAssertion(
	db: Db,
	assertion: string,
	clientId: string,
	credentials: { id: string; publicJwk: unknown; alg: 'RS256' | 'ES256' | 'EdDSA' | null }[],
	issuer: string,
	now: Date
): Promise<string> {
	let verified: { credentialId: string; payload: JWTPayload } | null = null;
	for (const credential of credentials) {
		if (credential.alg === null || credential.publicJwk === null) continue;
		try {
			// The algorithm is the stored one, never the header's: `none`, `HS256`
			// and a key confused for another type all fail here.
			const key = await importJWK(credential.publicJwk as JWK, credential.alg);
			const { payload } = await jwtVerify(assertion, key, {
				algorithms: [credential.alg],
				issuer: clientId,
				subject: clientId,
				clockTolerance: SKEW_S,
				currentDate: now,
				requiredClaims: ['exp', 'jti']
			});
			verified = { credentialId: credential.id, payload };
			break;
		} catch {
			// The next live key, during a rotation; none left is a refusal below.
		}
	}
	if (!verified) refuse('assertion did not verify against a live key');
	const { payload } = verified;

	// Exactly the issuer, as one string: `jose`'s audience check accepts this
	// server anywhere in an array, and a token endpoint URL is not the issuer.
	if (typeof payload.aud !== 'string' || payload.aud !== issuer) {
		refuse('assertion audience is not the issuer');
	}
	const nowS = Math.floor(now.getTime() / 1000);
	if (payload.exp! > nowS + MAX_LIFETIME_S + SKEW_S) refuse('assertion expires too far ahead');
	if (typeof payload.jti !== 'string' || payload.jti === '') refuse('assertion jti is not valid');

	// Only now, with the signature and every claim passed: a forged assertion
	// must not be able to spend a `jti` the genuine client has yet to use. Kept
	// until `exp` plus the skew, so the existing sweep clears it once a replay
	// could no longer verify anyway.
	const spent = await db
		.insert(oauthAssertionJti)
		.values({
			issuer: clientId,
			jti: payload.jti,
			expiresAt: new Date((payload.exp! + SKEW_S) * 1000)
		})
		.onConflictDoNothing()
		.returning({ jti: oauthAssertionJti.jti });
	if (spent.length === 0) refuse('replayed');

	return verified.credentialId;
}
