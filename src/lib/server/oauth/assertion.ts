import { createLocalJWKSet, decodeJwt, errors, jwtVerify, type JSONWebKeySet } from 'jose';
import { OAuthError } from './errors';
import { issuerKeySet } from './issuer-keys';

export const ASSERTION_GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
export const CLAUDE_CLIENT_ID = 'https://claude.ai/oauth/mcp-oauth-client-metadata';

const ASSERTION_TYP = 'oauth-id-jag+jwt';

export const SKEW_S = 60;

/** Anyone may send one, and decoding a huge nested JSON body blocks the event loop. */
export const MAX_ASSERTION_LENGTH = 8192;

export interface VerifiedAssertion {
	issuer: string;
	jti: string;
	/** `exp` plus the skew: until then a replay of the same `jti` must still be refused. */
	expiresAt: Date;
	email: string;
	subject: string;
	resource: string;
}

type KeySource = (issuer: string, opts: { forceRefresh: boolean }) => Promise<JSONWebKeySet>;

// `issuerKeySet` returns the same object until it refetches, so keys are imported once per fetch.
const localSets = new WeakMap<JSONWebKeySet, ReturnType<typeof createLocalJWKSet>>();

function localSet(keys: JSONWebKeySet): ReturnType<typeof createLocalJWKSet> {
	let set = localSets.get(keys);
	if (!set) {
		set = createLocalJWKSet(keys);
		localSets.set(keys, set);
	}
	return set;
}

// A fixed sentence, as it reaches the client: a `jose` message can quote a claim, even the email.
function refuse(
	code: 'invalid_grant' | 'invalid_target' | 'access_denied',
	description: string
): never {
	throw new OAuthError(code, description);
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

export async function verifyAssertion(
	assertion: string,
	input: {
		clientIdUrl: string;
		resource?: string;
		trustedIssuers: string[];
		audience: string;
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

	// Before any key is fetched, as the assertion chooses this URL. Refused like a bad signature, so
	// a caller cannot learn which issuers are trusted.
	const iss = unverified.iss;
	if (!isText(iss) || !input.trustedIssuers.includes(iss)) {
		refuse('invalid_grant', 'assertion signature or claims are not valid');
	}

	// A local key set never reads a `jwk`, `jku`, `x5u` or `x5c` from the header.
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
			if (!(error instanceof errors.JWKSNoMatchingKey)) throw error;
			({ payload } = await verify(true));
		}
	} catch (error) {
		if (error instanceof OAuthError) throw error;
		refuse('invalid_grant', 'assertion signature or claims are not valid');
	}

	// `jose` accepts an `aud` list that merely contains this server; it must be the only audience.
	const aud = payload.aud;
	const audOk =
		aud === input.audience || (Array.isArray(aud) && aud.length === 1 && aud[0] === input.audience);
	if (!audOk) refuse('invalid_grant', 'assertion audience is not this server');

	if (payload.client_id !== input.clientIdUrl) {
		refuse('invalid_grant', 'assertion client_id does not match the request');
	}

	if (!isText(payload.sub)) refuse('invalid_grant', 'assertion has no subject');
	if (!isText(payload.jti)) refuse('invalid_grant', 'assertion has no jti');

	// `jose` refuses a future `iat` only when a maximum age is set.
	const nowS = Math.floor(now.getTime() / 1000);
	if (payload.iat! > nowS + SKEW_S) refuse('invalid_grant', 'assertion was issued in the future');

	if (!isText(payload.email)) refuse('invalid_grant', 'assertion has no email address');
	// Only an explicit `false`: Claude does not document the claim.
	if (payload.email_verified === false) refuse('access_denied', 'email is not verified');

	const claimed = payload.resource;
	if (claimed !== undefined && typeof claimed !== 'string') {
		refuse('invalid_grant', 'assertion resource is not a string');
	}
	if (claimed !== undefined && input.resource !== undefined && claimed !== input.resource) {
		refuse('invalid_target', 'resource differs from the assertion');
	}
	const resource = claimed ?? input.resource;
	if (resource === undefined || !input.resources.includes(resource)) {
		refuse('invalid_target', `resource must be one of ${input.resources.join(', ')}`);
	}

	// A signed `exp` past what a Date can hold would otherwise fail at the insert.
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
