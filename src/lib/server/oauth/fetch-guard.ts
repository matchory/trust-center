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
}

export const DOCUMENT_MAX_BYTES = 16 * 1024;
export const DOCUMENT_TIMEOUT_MS = 3000;

/** Connects to the address already checked, so DNS rebinding cannot move the request. */
export function fetchPinned(
	url: URL,
	address: string,
	opts: { ca?: string; timeoutMs?: number; maxBytes?: number } = {}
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
				headers: { accept: 'application/json' },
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
