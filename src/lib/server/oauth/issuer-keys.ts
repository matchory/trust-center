import type { JSONWebKeySet } from 'jose';
import { guardedGet, type GuardedFetchOptions, type PinnedOptions } from './fetch-guard';
import { OAuthError } from './errors';

export interface IssuerKeyOptions extends GuardedFetchOptions {
	now?: Date;
	forceRefresh?: boolean;
	/** For an issuer whose discovery document is not below its own address. */
	discoveryUrl?: string;
	limits?: Pick<PinnedOptions, 'maxBytes' | 'timeoutMs'>;
}

const KEY_TTL_MS = 60 * 60_000;

/** Anyone can send an unknown `kid`; without a floor each would be a request to the issuer. */
const FORCE_REFRESH_MIN_MS = 60_000;

const cache = new Map<string, { keys: JSONWebKeySet; fetchedAt: Date }>();

// The floor is measured from here, not `fetchedAt`, which an issuer that is down never updates.
const lastAttempt = new Map<string, Date>();

const inFlight = new Map<string, Promise<JSONWebKeySet>>();

export function clearIssuerKeyCache(): void {
	cache.clear();
	lastAttempt.clear();
	inFlight.clear();
}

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

	// Held keys lapse one floor past their TTL, or a revoked key would be served while the issuer is
	// down.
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
		const discovery = await getJson(
			new URL(opts.discoveryUrl ?? `${issuer}/.well-known/openid-configuration`),
			opts
		);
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

async function getJson(url: URL, opts: IssuerKeyOptions): Promise<object> {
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
