import { isIP } from 'node:net';
import { request } from 'node:https';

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
