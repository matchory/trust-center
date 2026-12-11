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

/**
 * When a fetch was last started, whatever came of it. The floor above is
 * measured from here and not from `fetchedAt`: an issuer that is down never
 * updates `fetchedAt`, and every assertion with an unknown `kid` would
 * otherwise start a fresh pair of fetches.
 */
const lastAttempt = new Map<string, Date>();

/** Fetches in progress, so a burst of callers shares one. */
const inFlight = new Map<string, Promise<JSONWebKeySet>>();

/** For tests. */
export function clearIssuerKeyCache(): void {
	cache.clear();
	lastAttempt.clear();
	inFlight.clear();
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

	const pending = inFlight.get(issuer);
	if (pending) return pending;

	// Inside the window after any attempt, failed or not: serve what is held,
	// or refuse, without asking the issuer again.
	// Held keys only while they are at most one floor past their TTL: an issuer
	// that stays down would otherwise have its last keys served for as long as
	// assertions keep arriving, each one reopening the window, a revoked key included.
	const attempted = lastAttempt.get(issuer);
	if (attempted && now.getTime() - attempted.getTime() <= FORCE_REFRESH_MIN_MS) {
		if (cached && now.getTime() - cached.fetchedAt.getTime() <= KEY_TTL_MS + FORCE_REFRESH_MIN_MS) {
			return cached.keys;
		}
		throw new OAuthError('invalid_grant', 'issuer keys could not be fetched');
	}

	lastAttempt.set(issuer, now);
	const fetching = fetchKeys(issuer, now, opts).finally(() => inFlight.delete(issuer));
	inFlight.set(issuer, fetching);
	return fetching;
}

async function fetchKeys(
	issuer: string,
	now: Date,
	opts: IssuerKeyOptions
): Promise<JSONWebKeySet> {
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
