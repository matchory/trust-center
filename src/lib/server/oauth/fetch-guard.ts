import { Resolver } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { request } from 'node:https';

/**
 * Every range a server-side fetch on a stranger's behalf must not reach:
 * loopback, private, link-local (the cloud metadata service lives at
 * 169.254.169.254), shared address space (where a tailnet's 100.x addresses
 * are), multicast and the reserved blocks, in both families. An IPv4-mapped
 * IPv6 address is refused outright rather than unwrapped: nothing public needs
 * that spelling.
 */
const RESERVED = new BlockList();
for (const [network, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4]
] as const) {
	RESERVED.addSubnet(network, prefix, 'ipv4');
}
// The tunnelling and translation prefixes (NAT64, 6to4, Teredo, IPv4-compatible)
// each carry an IPv4 address inside, which may be a private one.
for (const [network, prefix] of [
	['::', 96],
	['::1', 128],
	['64:ff9b::', 96],
	['64:ff9b:1::', 48],
	['100::', 64],
	['2001::', 32],
	['2001:db8::', 32],
	['2002::', 16],
	['fc00::', 7],
	['fe80::', 10],
	['fec0::', 10],
	['ff00::', 8]
] as const) {
	RESERVED.addSubnet(network, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
	const family = isIP(address);
	if (family === 0) return false;
	// The mapped spelling (`::ffff:10.0.0.1`) is refused by its form, not by a
	// `::ffff:0:0/96` rule: BlockList checks an IPv4 address against IPv6 rules
	// through that same mapping, so such a rule would refuse every IPv4 address.
	if (family === 6 && /^::ffff:/i.test(address)) return false;
	return !RESERVED.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

export interface PinnedResponse {
	status: number;
	cacheControl: string | null;
	/** The body as UTF-8 text. */
	body: string;
	/**
	 * The same body as it came, for a caller that wants bytes (a font file).
	 * `fetchPinned` always sets it; a test's stand-in for a JSON document need not.
	 */
	bytes?: Uint8Array;
	/** The `content-type` header, for a caller that accepts only some (a logo). */
	contentType?: string | null;
	/** The `location` header, for a caller that follows a redirect itself. */
	location?: string | null;
}

export interface PinnedOptions {
	ca?: string;
	timeoutMs?: number;
	maxBytes?: number;
	/** The `accept` header; a JSON document unless the caller says otherwise. */
	accept?: string;
	/**
	 * Keep the first `maxBytes` of a longer body instead of refusing it, for a
	 * caller that reads only the start (a web page's head).
	 */
	partial?: boolean;
}

export const DOCUMENT_MAX_BYTES = 16 * 1024;

/** A body past the caller's limit: its own class, so a caller can say "too large" rather than "failed". */
export class ResponseTooLarge extends Error {}
export const DOCUMENT_TIMEOUT_MS = 3000;

/**
 * GETs `url` from `address`, an address already checked to be public. The
 * connection goes to that address, and the URL's host is kept for SNI and the
 * certificate check, so a resolver that answers differently the second time
 * (DNS rebinding) cannot move the request between the check and the fetch.
 * Redirects are not followed: a 3xx comes back as its status. The body is cut
 * off past `maxBytes` and the whole exchange past `timeoutMs`, both refused.
 *
 * `ca` exists for the tests, which serve a self-signed certificate.
 */
export function fetchPinned(
	url: URL,
	address: string,
	opts: PinnedOptions = {}
): Promise<PinnedResponse> {
	const maxBytes = opts.maxBytes ?? DOCUMENT_MAX_BYTES;
	const timeoutMs = opts.timeoutMs ?? DOCUMENT_TIMEOUT_MS;
	const family = isIP(address);

	return new Promise((resolve, reject) => {
		// A deadline on the whole exchange, not the socket's idle timeout: an idle
		// timeout resets on every byte, and a server dripping one byte just inside
		// it would hold this request (made for anyone who names a client_id) open
		// for hours.
		const deadline = setTimeout(
			() => req.destroy(new Error(`document took more than ${timeoutMs} ms (time limit)`)),
			timeoutMs
		);
		const settle =
			<T>(fn: (value: T) => void) =>
			(value: T) => {
				clearTimeout(deadline);
				fn(value);
			};
		resolve = settle(resolve);
		reject = settle(reject);

		const req = request(
			url,
			{
				method: 'GET',
				headers: { accept: opts.accept ?? 'application/json' },
				servername: url.hostname,
				ca: opts.ca,
				lookup: (_hostname, options, callback) => {
					// Node asks with `all: true` on recent versions; answer either way.
					if ((options as { all?: boolean }).all) {
						(callback as (err: null, addresses: { address: string; family: number }[]) => void)(
							null,
							[{ address, family }]
						);
					} else {
						callback(null, address, family);
					}
				}
			},
			(response) => {
				const chunks: Buffer[] = [];
				let size = 0;
				const done = () => {
					const body = Buffer.concat(chunks);
					resolve({
						status: response.statusCode ?? 0,
						cacheControl: response.headers['cache-control'] ?? null,
						contentType: response.headers['content-type'] ?? null,
						location: response.headers.location ?? null,
						body: body.toString('utf8'),
						bytes: new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
					});
				};
				response.on('data', (chunk: Buffer) => {
					size += chunk.length;
					if (size > maxBytes) {
						if (opts.partial) {
							chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
							done();
							req.destroy();
							return;
						}
						req.destroy(new ResponseTooLarge(`document is larger than ${maxBytes} bytes`));
						return;
					}
					chunks.push(chunk);
				});
				response.on('end', done);
				response.on('error', reject);
			}
		);
		req.on('error', reject);
		req.end();
	});
}

/**
 * The two seams of `guardedGet`: the tests answer the lookup and the fetch
 * themselves, so nothing in them touches the network.
 */
export interface GuardedFetchOptions {
	fetchDocument?: (url: URL, address: string) => Promise<PinnedResponse>;
	resolveHost?: (host: string) => Promise<string[]>;
}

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
	opts: GuardedFetchOptions & { limits?: Omit<PinnedOptions, 'ca'> } = {}
): Promise<PinnedResponse> {
	const response = await guardedFetch(url, opts);
	if (response.status !== 200) throw new Error(`document answered ${response.status}`);
	return response;
}

/**
 * `guardedGet` with the answer's status left to the caller, for one that
 * follows a redirect itself and so must see the 3xx: each hop is then its own
 * guarded request, its host checked again before any connection is made.
 */
export async function guardedFetch(
	url: URL,
	opts: GuardedFetchOptions & { limits?: Omit<PinnedOptions, 'ca'> } = {}
): Promise<PinnedResponse> {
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

	let response: PinnedResponse;
	try {
		response = await (
			opts.fetchDocument ?? ((target, address) => fetchPinned(target, address, opts.limits))
		)(url, addresses[0]!);
	} catch (cause) {
		throw new Error(`document could not be fetched: ${(cause as Error).message}`, { cause });
	}
	return response;
}
