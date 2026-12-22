import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { decodeJwt, importJWK, jwtVerify, type JWK, type JWTPayload } from 'jose';
import { isScope, type Scope } from '../../scopes';
import type { Db } from '../db';
import { limiterAddress } from '../http/client-ip';
import { oauthAssertionJti, servicePrincipal, servicePrincipalCredential } from '../db/schema';
import { tokenDigest, digestsMatch } from '../api/token-format';
import { MAX_ASSERTION_LENGTH, SKEW_S } from '../oauth/assertion';
import { OAuthError } from '../oauth/errors';
import { consumeRateLimit, rateLimitKey, refundRateLimit } from '../ratelimit';
import { liveCredential } from './store';

export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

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

const MAX_LIFETIME_S = 300;

const LIMIT = 10;
const WINDOW_S = 300;

// For the log only: every `invalid_client` gets the same body, so nothing tells the cases apart.
function refuse(description: string): never {
	throw new OAuthError('invalid_client', description);
}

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

/** More than one is refused (RFC 6749 §2.3), so none authenticates by the weaker. */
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

/** All are spent even when one refuses, so an address cannot dodge its own count. */
async function consume(db: Db, keys: string[]): Promise<void> {
	const results = await Promise.all(
		keys.map((key) => consumeRateLimit(db, { key, limit: LIMIT, windowSeconds: WINDOW_S }))
	);
	if (results.some((result) => !result.allowed)) refuse('throttled');
}

export async function authenticateClient(
	db: Db,
	input: ClientAuthInput,
	opts: { issuer: string; now?: Date }
): Promise<AuthenticatedClient> {
	const now = opts.now ?? new Date();
	const method = methodOf(input);

	const claimed = method.kind === 'secret' ? method.clientId : method.claimedIss;
	// Secrets only: signatures cannot be guessed, and anyone could lock out a client whose id they
	// know.
	const keys: string[] = [];
	if (method.kind === 'secret' && claimed !== null && claimed !== '') {
		keys.push(rateLimitKey('sp-auth:client', claimed));
	}
	// Always counted, or an assertion from an unreadable address would be throttled by nothing.
	keys.push(rateLimitKey('sp-auth:ip', limiterAddress(input.ip ?? null)));
	await consume(db, keys);

	if (method.kind === 'secret' && method.secret === null) refuse('malformed client secret');
	if (method.kind === 'key' && method.assertion === null) refuse('malformed client assertion');
	if (claimed === null || claimed === '') refuse('no client id');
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
				liveCredential(now)
			)
		);

	const credentialId =
		method.kind === 'secret'
			? matchSecret(method.secret!, credentials)
			: await verifyAssertion(db, method.assertion!, claimed, credentials, opts.issuer, now);

	await Promise.all(
		keys.map((key) => refundRateLimit(db, { key, windowSeconds: WINDOW_S, cost: 1 }))
	);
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

/** No early return, so the time taken does not tell which credential matched. */
function matchSecret(secret: string, credentials: { id: string; secretHash: string | null }[]) {
	const presented = tokenDigest(secret);
	let matched: string | null = null;
	for (const credential of credentials) {
		if (credential.secretHash === null) continue;
		if (digestsMatch(credential.secretHash, presented)) matched = credential.id;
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
			// The stored algorithm, never the header's, which could name `none` or `HS256`.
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

	// `jose` accepts this server anywhere in an `aud` array; it must be the only audience.
	if (typeof payload.aud !== 'string' || payload.aud !== issuer) {
		refuse('assertion audience is not the issuer');
	}
	const nowS = Math.floor(now.getTime() / 1000);
	if (payload.exp! > nowS + MAX_LIFETIME_S + SKEW_S) refuse('assertion expires too far ahead');
	if (typeof payload.jti !== 'string' || payload.jti === '') refuse('assertion jti is not valid');

	// Only after every check, so a forged assertion cannot spend the genuine client's `jti`.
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
