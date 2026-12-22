import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { oauthClient, oauthGrant } from '../db/schema';
import { OAuthError } from './errors';
import { fetchPinned, isPublicAddress, type PinnedResponse } from './fetch-guard';

export type DocumentResponse = PinnedResponse;

export interface ResolvedClient {
	id: string;
	clientIdUrl: string;
	host: string;
	name: string | null;
	homepage: string | null;
	redirectUris: string[];
}

export interface GuardedFetchOptions {
	fetchDocument?: (url: URL, address: string) => Promise<DocumentResponse>;
	resolveHost?: (host: string) => Promise<string[]>;
}

type ResolveOptions = GuardedFetchOptions & { now?: Date };

const MIN_CACHE_MS = 5 * 60_000;
const MAX_CACHE_MS = 24 * 60 * 60_000;

const LOOKUP_TIMEOUT_MS = 3000;

// Not `dns.lookup`: it runs on libuv's four threads uncancellably, so slow nameservers would stall
// every file read.
export async function resolveAll(
	host: string,
	opts: { servers?: string[]; timeoutMs?: number } = {}
): Promise<string[]> {
	// A resolver would look an address up as if it were a name.
	if (isIP(host)) return [host];

	const resolver = new Resolver({ timeout: 1000, tries: 2 });
	if (opts.servers) resolver.setServers(opts.servers);
	const deadline = setTimeout(() => resolver.cancel(), opts.timeoutMs ?? LOOKUP_TIMEOUT_MS);
	// Any other failure refuses the host, as that family went unchecked.
	const orNone = (cause: NodeJS.ErrnoException): string[] => {
		if (cause.code === 'ENODATA') return [];
		throw cause;
	};
	try {
		const [v4, v6] = await Promise.all([
			resolver.resolve4(host).catch(orNone),
			resolver.resolve6(host).catch(orNone)
		]);
		return [...v4, ...v6];
	} finally {
		clearTimeout(deadline);
		resolver.cancel();
	}
}

export async function guardedGet(
	url: URL,
	opts: GuardedFetchOptions = {}
): Promise<DocumentResponse> {
	let addresses: string[];
	try {
		addresses = await (opts.resolveHost ?? resolveAll)(url.hostname);
	} catch (cause) {
		throw new Error(`host could not be resolved: ${(cause as Error).message}`);
	}
	if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
		throw new Error(`host does not resolve to public addresses only: ${addresses.join(', ')}`);
	}

	let response: DocumentResponse;
	try {
		response = await (opts.fetchDocument ?? ((target, address) => fetchPinned(target, address)))(
			url,
			addresses[0]!
		);
	} catch (cause) {
		throw new Error(`document could not be fetched: ${(cause as Error).message}`);
	}
	if (response.status !== 200) throw new Error(`document answered ${response.status}`);
	return response;
}

export async function resolveClient(
	db: Db,
	clientIdUrl: string,
	opts: ResolveOptions = {}
): Promise<ResolvedClient> {
	const now = opts.now ?? new Date();
	let url: URL;
	try {
		url = new URL(clientIdUrl);
	} catch {
		throw new OAuthError('invalid_client', 'client_id is not a URL');
	}
	if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
		throw new OAuthError('invalid_client', 'client_id must be a plain https URL');
	}
	if (url.pathname === '/' || url.pathname === '') {
		throw new OAuthError('invalid_client', 'client_id must name a document, not a site');
	}

	const [cached] = await db
		.select()
		.from(oauthClient)
		.where(eq(oauthClient.clientIdUrl, clientIdUrl));
	if (cached && cached.cacheUntil > now) return fromRow(cached.id, clientIdUrl, cached);

	// One answer for every failure, or anyone could map what this server can reach.
	let response: DocumentResponse;
	try {
		response = await guardedGet(url, opts);
	} catch (cause) {
		console.warn(
			JSON.stringify({
				level: 'warn',
				scope: 'oauth',
				host: url.hostname,
				message: (cause as Error).message
			})
		);
		throw new OAuthError('invalid_client', 'client metadata document could not be fetched');
	}

	const metadata = parseDocument(response.body, clientIdUrl);
	const cacheUntil = new Date(now.getTime() + cacheLifetime(response.cacheControl));
	const host = url.host;

	const [row] = await db
		.insert(oauthClient)
		.values({ clientIdUrl, host, metadata, fetchedAt: now, cacheUntil })
		.onConflictDoUpdate({
			target: oauthClient.clientIdUrl,
			set: { host, metadata, fetchedAt: now, cacheUntil }
		})
		.returning();
	return fromRow(row!.id, clientIdUrl, row!);
}

/** A client with any grant stays, live or not: grants are never deleted. */
export async function sweepUnusedClients(db: Db): Promise<void> {
	await db.delete(oauthClient).where(
		sql`${oauthClient.fetchedAt} < now() - make_interval(hours => 24)
			    AND NOT EXISTS (
				    SELECT 1 FROM ${oauthGrant} WHERE ${oauthGrant.clientId} = ${oauthClient.id}
			    )`
	);
}

interface ClientDocument {
	client_id: string;
	client_name?: string;
	client_uri?: string;
	redirect_uris: string[];
	token_endpoint_auth_method?: string;
}

// Characters that reorder text or show as nothing. The Hangul fillers are escaped because they are
// invisible.
const UNSHOWABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]/gu;

const NAME_MAX = 80;

const URI_MAX = 512;

/** By code point, so no surrogate pair is split. */
function shownText(value: unknown, max: number): string | null {
	if (typeof value !== 'string') return null;
	const text = Array.from(value.replace(UNSHOWABLE, '').trim()).slice(0, max).join('').trim();
	return text === '' ? null : text;
}

/** Never the parent host: `evil.github.io` could otherwise claim `github.io`. */
function homepageOf(value: unknown, clientHost: string): string | null {
	if (typeof value !== 'string' || value.length > URI_MAX) return null;
	if (value.replace(UNSHOWABLE, '') !== value) return null;
	try {
		const url = new URL(value);
		if (url.protocol !== 'https:' || url.username || url.password) return null;
		const host = url.hostname;
		if (host !== clientHost && !host.endsWith(`.${clientHost}`)) return null;
		return url.href.length > URI_MAX ? null : url.href;
	} catch {
		return null;
	}
}

function parseDocument(body: string, clientIdUrl: string): ClientDocument {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		throw new OAuthError('invalid_client', 'client metadata document is not JSON');
	}
	const doc = parsed as Partial<ClientDocument>;
	if (doc.client_id !== clientIdUrl) {
		throw new OAuthError('invalid_client', 'client metadata document names another client_id');
	}
	if (
		!Array.isArray(doc.redirect_uris) ||
		doc.redirect_uris.length === 0 ||
		!doc.redirect_uris.every((uri) => typeof uri === 'string')
	) {
		throw new OAuthError('invalid_client', 'client metadata document lists no redirect_uris');
	}
	if (doc.token_endpoint_auth_method !== undefined && doc.token_endpoint_auth_method !== 'none') {
		throw new OAuthError('invalid_client', 'only public clients (token_endpoint_auth_method none)');
	}
	return {
		client_id: doc.client_id,
		client_name: shownText(doc.client_name, NAME_MAX) ?? undefined,
		client_uri: homepageOf(doc.client_uri, new URL(clientIdUrl).hostname) ?? undefined,
		redirect_uris: doc.redirect_uris,
		token_endpoint_auth_method: doc.token_endpoint_auth_method
	};
}

function cacheLifetime(cacheControl: string | null): number {
	const maxAge = /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl ?? '');
	const asked = maxAge ? Number(maxAge[1]!) * 1000 : 0;
	return Math.min(MAX_CACHE_MS, Math.max(MIN_CACHE_MS, asked));
}

function fromRow(
	id: string,
	clientIdUrl: string,
	row: { host: string; metadata: unknown }
): ResolvedClient {
	const doc = row.metadata as ClientDocument;
	// A cached row may predate the cleaning on the way in.
	return {
		id,
		clientIdUrl,
		host: row.host,
		name: shownText(doc.client_name, NAME_MAX),
		homepage: homepageOf(doc.client_uri, new URL(clientIdUrl).hostname),
		redirectUris: doc.redirect_uris
	};
}

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** A loopback port is chosen when the client starts, so it is not compared (RFC 8252 §7.3). */
export function assertRedirectAllowed(client: ResolvedClient, redirectUri: string): void {
	let target: URL;
	try {
		target = new URL(redirectUri);
	} catch {
		throw new OAuthError('invalid_request', 'redirect_uri is not a URL');
	}

	const loopback = target.protocol === 'http:' && LOOPBACK.has(target.hostname);
	const sameHost = target.protocol === 'https:' && target.host === client.host;
	if (!loopback && !sameHost) {
		throw new OAuthError('invalid_request', "redirect_uri is not on the client's host");
	}

	const listed = client.redirectUris.some((uri) => {
		if (!loopback) return uri === target.href;
		try {
			const candidate = new URL(uri);
			return (
				candidate.protocol === 'http:' &&
				candidate.hostname === target.hostname &&
				candidate.pathname === target.pathname &&
				candidate.search === target.search
			);
		} catch {
			return false;
		}
	});
	if (!listed) throw new OAuthError('invalid_request', 'redirect_uri is not listed by the client');
}
