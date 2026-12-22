import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import {
	EgressDestinationRejected,
	resolveDestination,
	validateEndpointUrl,
	type AllowEntry,
	type LookupAll,
	type PinnedAddress
} from './destination';
import type { DeliveryErrorReason } from '../db/schema';

const EGRESS_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 8192;
export const MAX_ATTEMPTS = 5;
const RETRY_AFTER_CAP_SECONDS = 900;

export function backoffMinutes(attempt: number): number {
	return 2 ** (attempt - 1);
}

export function classifyResponse(
	statusCode: number,
	retryAfter: string | null
): { retryable: boolean; retryAfterSeconds: number | null } {
	if (statusCode === 429) {
		const parsed = Number(retryAfter);
		const seconds =
			retryAfter !== null && Number.isFinite(parsed) && parsed >= 0
				? Math.min(parsed, RETRY_AFTER_CAP_SECONDS)
				: null;
		return { retryable: true, retryAfterSeconds: seconds };
	}

	if (statusCode === 408 || statusCode >= 500) return { retryable: true, retryAfterSeconds: null };

	return { retryable: false, retryAfterSeconds: null };
}

export type PostOutcome =
	| { kind: 'delivered'; statusCode: number }
	| {
			kind: 'failed';
			statusCode: number | null;
			reason: DeliveryErrorReason;
			retryable: boolean;
			retryAfterSeconds: number | null;
	  };

export interface PostInput {
	url: string;
	enabled: boolean;
	allow: readonly AllowEntry[];
	body: string;
	contentType: string;
	headers: Record<string, string>;
	pinnedAddress?: PinnedAddress;
	lookup?: LookupAll;
}

function refused(reason: DeliveryErrorReason): PostOutcome {
	return { kind: 'failed', statusCode: null, reason, retryable: false, retryAfterSeconds: null };
}

/** Enforces the kill switch and URL validation itself, so no caller can omit them. */
export async function postEvent(input: PostInput): Promise<PostOutcome> {
	if (!input.enabled) return refused('egress_disabled');

	// Re-validated on every attempt: the row or the allowlist can change after the save.
	let url: URL;
	try {
		url = validateEndpointUrl(input.url, input.allow);
	} catch (cause) {
		if (cause instanceof EgressDestinationRejected) return refused(cause.reason);
		throw cause;
	}

	let pinned: PinnedAddress;
	try {
		pinned = input.pinnedAddress ?? (await resolveDestination(url, input.allow, input.lookup));
	} catch (cause) {
		if (cause instanceof EgressDestinationRejected) return refused('destination_denied');
		throw cause;
	}

	const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
	const payload = Buffer.from(input.body, 'utf8');

	return new Promise<PostOutcome>((resolve) => {
		const clientRequest = send({
			protocol: url.protocol,
			hostname: url.hostname,
			port: pinned.port,
			path: `${url.pathname}${url.search}`,
			method: 'POST',
			headers: {
				...input.headers,
				'content-type': input.contentType,
				'content-length': payload.byteLength
			},
			timeout: EGRESS_TIMEOUT_MS,
			// Connects to the address that was classified, not to what a second DNS lookup returns.
			lookup: (_hostname, options, callback) => {
				if (options && (options as { all?: boolean }).all) {
					(callback as unknown as (error: null, addresses: unknown[]) => void)(null, [
						{ address: pinned.address, family: pinned.family }
					]);
					return;
				}
				(callback as (error: null, address: string, family: number) => void)(
					null,
					pinned.address,
					pinned.family
				);
			}
		});

		let settled = false;
		const settle = (outcome: PostOutcome) => {
			if (settled) return;
			settled = true;
			clientRequest.destroy();
			resolve(outcome);
		};

		clientRequest.on('response', (response) => {
			const statusCode = response.statusCode ?? 0;

			if (statusCode >= 300 && statusCode < 400) {
				settle({
					kind: 'failed',
					statusCode,
					reason: 'redirect_refused',
					retryable: false,
					retryAfterSeconds: null
				});
				return;
			}

			// Counted as it arrives: buffering first is what a huge response exploits.
			let seen = 0;
			response.on('data', (chunk: Buffer) => {
				seen += chunk.byteLength;
				if (seen > MAX_RESPONSE_BYTES) response.destroy();
			});

			const finish = () => {
				if (statusCode >= 200 && statusCode < 300) {
					settle({ kind: 'delivered', statusCode });
					return;
				}

				const classification = classifyResponse(
					statusCode,
					(response.headers['retry-after'] as string | null | undefined) ?? null
				);
				settle({
					kind: 'failed',
					statusCode,
					reason: 'http_status',
					retryable: classification.retryable,
					retryAfterSeconds: classification.retryAfterSeconds
				});
			};

			response.on('end', finish);
			// destroy() ends the stream without 'end'.
			response.on('close', finish);
		});

		clientRequest.on('timeout', () => {
			settle({
				kind: 'failed',
				statusCode: null,
				reason: 'timeout',
				retryable: true,
				retryAfterSeconds: null
			});
		});

		clientRequest.on('error', () => {
			settle({
				kind: 'failed',
				statusCode: null,
				reason: 'network',
				retryable: true,
				retryAfterSeconds: null
			});
		});

		clientRequest.end(payload);
	});
}
