import { Resolver } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { request } from 'node:https';

// Link-local holds the cloud metadata service (169.254.169.254), and 100.64/10 a tailnet's
// addresses.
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
// These prefixes carry an IPv4 address inside, which may be a private one.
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
	// Not a `::ffff:0:0/96` rule: BlockList maps IPv4 into that range, so it would refuse every IPv4
	// address.
	if (family === 6 && /^::ffff:/i.test(address)) return false;
	return !RESERVED.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

export interface PinnedResponse {
	status: number;
	cacheControl: string | null;
	body: string;
	bytes?: Uint8Array;
	contentType?: string | null;
	location?: string | null;
}

export interface PinnedOptions {
	ca?: string;
	timeoutMs?: number;
	maxBytes?: number;
	accept?: string;
	/** Keep the first `maxBytes` of a longer body instead of refusing it. */
	partial?: boolean;
}

export const DOCUMENT_MAX_BYTES = 16 * 1024;

export class ResponseTooLarge extends Error {}
export const DOCUMENT_TIMEOUT_MS = 3000;

/** Connects to the address already checked, so DNS rebinding cannot move the request. */
export function fetchPinned(
	url: URL,
	address: string,
	opts: PinnedOptions = {}
): Promise<PinnedResponse> {
	const maxBytes = opts.maxBytes ?? DOCUMENT_MAX_BYTES;
	const timeoutMs = opts.timeoutMs ?? DOCUMENT_TIMEOUT_MS;
	const family = isIP(address);

	return new Promise((resolve, reject) => {
		// Not the socket's idle timeout, which resets on every byte: a dripping server would hold it
		// open.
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
					// Newer Node versions ask with `all: true`.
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

export interface GuardedFetchOptions {
	fetchDocument?: (url: URL, address: string) => Promise<PinnedResponse>;
	resolveHost?: (host: string) => Promise<string[]>;
}

const LOOKUP_TIMEOUT_MS = 3000;

/**
 * Not `dns.lookup`: it runs on libuv's four-thread pool and cannot be cancelled, so a few slow
 * nameservers would hold up every file read in the process. `servers` is for the tests.
 */
export async function resolveAll(
	host: string,
	opts: { servers?: string[]; timeoutMs?: number } = {}
): Promise<string[]> {
	// A resolver would look an address up as if it were a name.
	if (isIP(host)) return [host];

	const resolver = new Resolver({ timeout: 1000, tries: 2 });
	if (opts.servers) resolver.setServers(opts.servers);
	const deadline = setTimeout(() => resolver.cancel(), opts.timeoutMs ?? LOOKUP_TIMEOUT_MS);
	// Any failure but "none" refuses the host: that family's addresses went unchecked.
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
	opts: GuardedFetchOptions & { limits?: Omit<PinnedOptions, 'ca'> } = {}
): Promise<PinnedResponse> {
	const response = await guardedFetch(url, opts);
	if (response.status !== 200) throw new Error(`document answered ${response.status}`);
	return response;
}

/**
 * Connects to the address it checked. A redirect is not followed: the caller must bring each hop
 * back through here. The error's message is for the log only.
 */
export async function guardedFetch(
	url: URL,
	opts: GuardedFetchOptions & { limits?: Omit<PinnedOptions, 'ca'> } = {}
): Promise<PinnedResponse> {
	let addresses: string[];
	try {
		addresses = await (opts.resolveHost ?? resolveAll)(url.hostname);
	} catch (cause) {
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
