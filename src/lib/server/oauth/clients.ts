import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db';
import { oauthClient, oauthGrant } from '../db/schema';
import { OAuthError } from './errors';
import { isPublicAddress } from '../http/addresses';
import { fetchPinned, type PinnedResponse } from './fetch-guard';

export type DocumentResponse = PinnedResponse;

export interface ResolvedClient {
	/** `oauth_client.id`. */
	id: string;
	clientIdUrl: string;
	/** Who the client is, on the consent page and in the audit log. */
	host: string;
	/** The client's own claim, made fit to show (`shownText`); null when it made none. */
	name: string | null;
	/** The client's own claim of a homepage: an https URL, or null. */
	homepage: string | null;
	redirectUris: string[];
}

export interface GuardedFetchOptions {
	fetchDocument?: (url: URL, address: string) => Promise<DocumentResponse>;
	resolveHost?: (host: string) => Promise<string[]>;
}

type ResolveOptions = GuardedFetchOptions & { now?: Date };

/** The cache lifetime a document asks for, kept between five minutes and a day. */
const MIN_CACHE_MS = 5 * 60_000;
const MAX_CACHE_MS = 24 * 60 * 60_000;

/** A resolver that answers slowly is refused like a slow document. */
const LOOKUP_TIMEOUT_MS = 3000;

/**
 * Every address of `host`, in both families. Asked of the nameservers directly
 * rather than through `dns.lookup`: that call runs on libuv's four-thread pool
 * and cannot be cancelled, so four slow lookups, which anyone can cause by
 * naming a client_id on a slow nameserver, would hold up every file read and
 * every other lookup in the process long after their own timeout. The price is
 * that `/etc/hosts` is not read: a client's host must be in the DNS.
 *
 * `servers` exists for the tests, which run a nameserver of their own.
 */
export async function resolveAll(
	host: string,
	opts: { servers?: string[]; timeoutMs?: number } = {}
): Promise<string[]> {
	// A resolver looks an address up as if it were a name; `lookup` returned it.
	if (isIP(host)) return [host];

	const resolver = new Resolver({ timeout: 1000, tries: 2 });
	if (opts.servers) resolver.setServers(opts.servers);
	// One deadline for both questions and every retry: `cancel` rejects what is
	// still outstanding.
	const deadline = setTimeout(() => resolver.cancel(), opts.timeoutMs ?? LOOKUP_TIMEOUT_MS);
	// A host with addresses in one family only is ordinary; any other failure
	// of either question refuses the host, since the family that failed is the
	// one whose addresses went unchecked.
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

/**
 * GETs a document on a stranger's behalf: every address the host resolves to
 * must be public before any connection is made, and the connection goes to
 * the address that was checked. A non-200 answer is a throw too. The message
 * is for the log only; callers answer with a refusal of their own.
 */
export async function guardedGet(
	url: URL,
	opts: GuardedFetchOptions = {}
): Promise<DocumentResponse> {
	let addresses: string[];
	try {
		addresses = await (opts.resolveHost ?? resolveAll)(url.hostname);
	} catch (cause) {
		// A host that does not resolve is the client's problem, said as one, not a 500.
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

/**
 * The client a Client ID Metadata Document describes (operations spec
 * §Identity and OAuth). The client id is the document's HTTPS URL; the host is
 * the only identity the consent page and the audit log use, because it is the
 * one thing about the client its operator cannot choose freely.
 *
 * The fetch is a request made on a stranger's behalf, so every address the
 * host resolves to must be public before any connection is made, and the
 * connection goes to the address that was checked.
 */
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

	// One answer for every way of not reaching the document. This runs for
	// anyone who names a client_id, and a resolver's or a socket's own words
	// (which name resolves, to what, which port refuses) would let them map
	// whatever this server can see. The difference goes to the log.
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

/**
 * Deletes clients nobody consented to, a day after their document was last
 * fetched. Asking `/auth/oauth/authorize` about a client is enough to store one,
 * and that endpoint is open to anyone. A client with a grant stays, however
 * old and whether or not the grant is live: grants are never deleted and name
 * their client. A day is the longest a document is cached for, so nothing
 * deleted here would have been served without a fresh fetch.
 */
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

/**
 * What a name must not carry: controls (C0, C1), every format character (the
 * marks, embeddings, overrides and isolates that reorder text, and the
 * zero-width characters, soft hyphen, byte-order mark and tag characters that
 * show as nothing), the line and paragraph separators, and the Hangul fillers,
 * letters that render blank. The fillers are written as escapes because the
 * characters themselves are invisible.
 */
const UNSHOWABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]/gu;

/** The longest client name the consent page shows, in characters. */
const NAME_MAX = 80;

/** The longest homepage kept; a longer one is dropped, since a cut URL is another URL. */
const URI_MAX = 512;

/**
 * Text from a client's document, made fit to show a person deciding whether
 * to trust it: no character that breaks the line or reorders what follows (an
 * override could make "evil" read as "live"), and no more than `max`
 * characters, counted by code point so no pair is split. Null when nothing is
 * left, so the page falls back to the host.
 */
function shownText(value: unknown, max: number): string | null {
	if (typeof value !== 'string') return null;
	const text = Array.from(value.replace(UNSHOWABLE, '').trim()).slice(0, max).join('').trim();
	return text === '' ? null : text;
}

/**
 * A homepage worth linking to: https, with no credentials in it, not too long,
 * and on the client document's own host or a subdomain of it. The page shows
 * it beside the client's own claim of a name, and the two together on any host
 * could read as anybody's ("Claude", claude.ai). Not its parent: a client on
 * `evil.github.io` would otherwise claim `github.io`.
 */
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
	// A public client: it has no secret to present, and PKCE is what binds the
	// code to it. A document asking for any other method is a client this
	// server does not support.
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
	// Again on the way out: a row stored before the document was cleaned on
	// the way in is shown until its cache lapses.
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

/**
 * A redirect the client's document lists, on the client's own host over
 * HTTPS, or on loopback over HTTP for a client running on the person's
 * machine. A loopback redirect's port is chosen when the client starts, so it
 * is compared without it (RFC 8252 §7.3).
 */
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
