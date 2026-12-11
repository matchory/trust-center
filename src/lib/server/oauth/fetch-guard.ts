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
	body: string;
}

export const DOCUMENT_MAX_BYTES = 16 * 1024;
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
	opts: { ca?: string; timeoutMs?: number; maxBytes?: number } = {}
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
				headers: { accept: 'application/json' },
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
				response.on('data', (chunk: Buffer) => {
					size += chunk.length;
					if (size > maxBytes) {
						req.destroy(new Error('document is larger than 16 KiB'));
						return;
					}
					chunks.push(chunk);
				});
				response.on('end', () =>
					resolve({
						status: response.statusCode ?? 0,
						cacheControl: response.headers['cache-control'] ?? null,
						body: Buffer.concat(chunks).toString('utf8')
					})
				);
				response.on('error', reject);
			}
		);
		req.on('error', reject);
		req.end();
	});
}
