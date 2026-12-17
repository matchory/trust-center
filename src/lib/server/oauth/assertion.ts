import { createLocalJWKSet, decodeJwt, errors, jwtVerify, type JSONWebKeySet } from 'jose';
import { OAuthError } from './errors';
import { issuerKeySet } from './issuer-keys';

export const ASSERTION_GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
export const CLAUDE_CLIENT_ID = 'https://claude.ai/oauth/mcp-oauth-client-metadata';

/** The header `typ` of an Identity Assertion JWT Authorization Grant. */
const ASSERTION_TYP = 'oauth-id-jag+jwt';

/** Seconds of clock skew allowed on `exp` and `iat`, both ways. */
export const SKEW_S = 60;

/**
 * The longest assertion read at all. Anyone may send one, and decoding parses
 * its JSON whole: a 37 MB body of nested JSON cost gigabytes and seconds of a
 * blocked event loop. A genuine ID-JAG is well under a kilobyte.
 */
export const MAX_ASSERTION_LENGTH = 8192;

export interface VerifiedAssertion {
	issuer: string;
	jti: string;
	/** `exp` plus the skew: until then a replay of the same `jti` must still be refused. */
	expiresAt: Date;
	email: string;
	/** The issuer's `sub`: pinned on the grant, never written to the log or the audit trail. */
	subject: string;
	resource: string;
}

type KeySource = (issuer: string, opts: { forceRefresh: boolean }) => Promise<JSONWebKeySet>;

/**
 * One local key set per fetched key set: jose keeps the keys it has imported
 * inside it, and `issuerKeySet` returns the same object until it refetches, so
 * the import happens once per fetch rather than once per request.
 */
const localSets = new WeakMap<JSONWebKeySet, ReturnType<typeof createLocalJWKSet>>();

function localSet(keys: JSONWebKeySet): ReturnType<typeof createLocalJWKSet> {
	let set = localSets.get(keys);
	if (!set) {
		set = createLocalJWKSet(keys);
		localSets.set(keys, set);
	}
	return set;
}

/**
 * Every description here reaches the client, so each is a fixed sentence: a
 * `jose` message can quote a claim, and a claim can be the email address.
 */
function refuse(
	code: 'invalid_grant' | 'invalid_target' | 'access_denied',
	description: string
): never {
	throw new OAuthError(code, description);
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/**
 * Whether an ID-JAG is genuine and meant for this server (spec §Checking the
 * assertion). It decides nothing about the person: finding the staff member
 * for `email`, the client's metadata document and replay of `jti` are the
 * caller's, in that order after this has passed.
 */
export async function verifyAssertion(
	assertion: string,
	input: {
		clientIdUrl: string;
		/** The request's `resource`, if any. */
		resource?: string;
		trustedIssuers: string[];
		/** BASE_URL, the AS issuer. */
		audience: string;
		/** agentResources(). */
		resources: string[];
		now?: Date;
		keys?: KeySource;
	}
): Promise<VerifiedAssertion> {
	const now = input.now ?? new Date();
	const keys: KeySource = input.keys ?? issuerKeySet;

	if (assertion.length > MAX_ASSERTION_LENGTH) refuse('invalid_grant', 'assertion is too long');

	let unverified;
	try {
		unverified = decodeJwt(assertion);
	} catch {
		refuse('invalid_grant', 'assertion is not a JWT');
	}

	// Before any key is fetched: the issuer is the only URL the assertion
	// chooses, and an exact match means it can only choose one we were told of.
	// Refused in the words of a bad signature, so a caller cannot learn which
	// issuers are trusted by asking; the log line still says `untrusted`.
	const iss = unverified.iss;
	if (!isText(iss) || !input.trustedIssuers.includes(iss)) {
		refuse('invalid_grant', 'assertion signature or claims are not valid');
	}

	// The key set is always the issuer's own. A `jwk`, `jku`, `x5u` or `x5c` in
	// the header is never consulted, because a local key set reads none of them.
	const verify = async (forceRefresh: boolean) =>
		jwtVerify(assertion, localSet(await keys(iss, { forceRefresh })), {
			algorithms: ['ES256', 'RS256'],
			typ: ASSERTION_TYP,
			issuer: iss,
			clockTolerance: SKEW_S,
			currentDate: now,
			requiredClaims: ['exp', 'iat', 'sub', 'jti']
		});

	let payload;
	try {
		try {
			({ payload } = await verify(false));
		} catch (error) {
			// A rotated key: ask once more, past the cache. The key source bounds
			// how often that reaches the issuer.
			if (!(error instanceof errors.JWKSNoMatchingKey)) throw error;
			({ payload } = await verify(true));
		}
	} catch (error) {
		if (error instanceof OAuthError) throw error;
		refuse('invalid_grant', 'assertion signature or claims are not valid');
	}

	// `jose` only checks `aud` against a list it may find anywhere in the claim;
	// this server must be the only audience, or a token for another would do.
	const aud = payload.aud;
	const audOk =
		aud === input.audience || (Array.isArray(aud) && aud.length === 1 && aud[0] === input.audience);
	if (!audOk) refuse('invalid_grant', 'assertion audience is not this server');

	if (payload.client_id !== input.clientIdUrl) {
		refuse('invalid_grant', 'assertion client_id does not match the request');
	}

	if (!isText(payload.sub)) refuse('invalid_grant', 'assertion has no subject');
	if (!isText(payload.jti)) refuse('invalid_grant', 'assertion has no jti');

	// `jose` checks `iat` in the future only alongside a maximum age, which this
	// grant does not have, so it is checked here.
	const nowS = Math.floor(now.getTime() / 1000);
	if (payload.iat! > nowS + SKEW_S) refuse('invalid_grant', 'assertion was issued in the future');

	if (!isText(payload.email)) refuse('invalid_grant', 'assertion has no email address');
	// Only an explicit `false`: Claude does not document the claim, so its
	// absence says nothing, but an issuer that says so is believed.
	if (payload.email_verified === false) refuse('access_denied', 'email is not verified');

	const claimed = payload.resource;
	if (claimed !== undefined && typeof claimed !== 'string') {
		refuse('invalid_grant', 'assertion resource is not a string');
	}
	if (claimed !== undefined && input.resource !== undefined && claimed !== input.resource) {
		refuse('invalid_target', 'resource differs from the assertion');
	}
	// Neither naming one is a refusal too: a grant is for exactly one resource.
	const resource = claimed ?? input.resource;
	if (resource === undefined || !input.resources.includes(resource)) {
		refuse('invalid_target', `resource must be one of ${input.resources.join(', ')}`);
	}

	// A signed `exp` past what a Date can hold would reach the replay table as
	// an invalid timestamp and fail there, outside any refusal.
	const expiresAt = new Date((payload.exp! + SKEW_S) * 1000);
	if (Number.isNaN(expiresAt.getTime())) refuse('invalid_grant', 'assertion expiry is not valid');

	return {
		issuer: iss,
		jti: payload.jti,
		expiresAt,
		email: payload.email,
		subject: payload.sub,
		resource
	};
}
