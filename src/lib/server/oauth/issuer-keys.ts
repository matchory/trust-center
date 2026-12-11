import type { JSONWebKeySet } from 'jose';
import { guardedGet, type GuardedFetchOptions } from './clients';
import { OAuthError } from './errors';

export interface IssuerKeyOptions extends GuardedFetchOptions {
	now?: Date;
	forceRefresh?: boolean;
}

/** How long an issuer's keys are trusted without asking again. */
const KEY_TTL_MS = 60 * 60_000;

/**
 * The shortest gap between two forced refetches. An assertion with an unknown
 * `kid` triggers one, and anyone can send such an assertion, so without a floor
 * every bad token would be a request to the issuer.
 */
const FORCE_REFRESH_MIN_MS = 60_000;

const cache = new Map<string, { keys: JSONWebKeySet; fetchedAt: Date }>();

/** For tests. */
export function clearIssuerKeyCache(): void {
	cache.clear();
}

/**
 * The signing keys of a trusted assertion issuer, found through its OpenID
 * discovery document. Both documents are fetched through the same guard as a
 * client's metadata document, since the issuer string is the only thing about
 * the request this server did not choose. Every failure is one refusal; what
 * went wrong goes to the log.
 */
export async function issuerKeySet(
	issuer: string,
	opts: IssuerKeyOptions = {}
): Promise<JSONWebKeySet> {
	const now = opts.now ?? new Date();
	const cached = cache.get(issuer);
	if (cached) {
		const age = now.getTime() - cached.fetchedAt.getTime();
		if (age <= (opts.forceRefresh ? FORCE_REFRESH_MIN_MS : KEY_TTL_MS)) return cached.keys;
	}

	try {
		const discovery = await getJson(new URL(`${issuer}/.well-known/openid-configuration`), opts);
		const { issuer: claimed, jwks_uri: jwksUri } = discovery as {
			issuer?: unknown;
			jwks_uri?: unknown;
		};
		if (claimed !== issuer) throw new Error('discovery document names another issuer');
		if (typeof jwksUri !== 'string' || !jwksUri.startsWith('https://')) {
			throw new Error('jwks_uri is not an https URL');
		}
		const keys = (await getJson(new URL(jwksUri), opts)) as JSONWebKeySet;
		if (!Array.isArray(keys.keys)) throw new Error('jwks has no keys array');
		cache.set(issuer, { keys, fetchedAt: now });
		return keys;
	} catch (cause) {
		console.warn(
			JSON.stringify({
				level: 'warn',
				scope: 'oauth',
				issuer,
				message: `issuer keys could not be fetched: ${(cause as Error).message}`
			})
		);
		throw new OAuthError('invalid_grant', 'issuer keys could not be fetched');
	}
}

async function getJson(url: URL, opts: GuardedFetchOptions): Promise<object> {
	const response = await guardedGet(url, opts);
	let parsed: unknown;
	try {
		parsed = JSON.parse(response.body);
	} catch {
		throw new Error('document is not JSON');
	}
	if (typeof parsed !== 'object' || parsed === null) throw new Error('document is not an object');
	return parsed;
}
