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

const EGRESS_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 8 * 1024;
/** For an answer that is read: Slack's holds the whole message it posted. */
export const READ_ANSWER_BYTES = 256 * 1024;
const RETRY_AFTER_CAP_SECONDS = 24 * 60 * 60;

const RETRY_SECONDS = [5, 300, 1800, 7200, 18_000, 36_000, 50_400, 72_000, 86_400];
export const MAX_ATTEMPTS = RETRY_SECONDS.length + 1;

/** Never sooner than the schedule: a `Retry-After: 0` would spend every attempt within a minute. */
export function retryDelaySeconds(
	attempt: number,
	retryAfterSeconds: number | null,
	random = Math.random()
): number {
	const scheduled = RETRY_SECONDS[Math.min(attempt, RETRY_SECONDS.length) - 1]!;
	return Math.max(scheduled * (1 + random * 0.1), retryAfterSeconds ?? 0);
}

export function parseRetryAfter(value: string | undefined, now = Date.now()): number | null {
	if (value === undefined || value.trim() === '') return null;
	const seconds = /^\d+$/.test(value.trim())
		? Number(value)
		: Math.ceil((Date.parse(value) - now) / 1000);
	if (!Number.isFinite(seconds) || seconds < 0) return null;
	return Math.min(seconds, RETRY_AFTER_CAP_SECONDS);
}

/** Where a chat service put a message. */
export interface PostedMessage {
	messageId: string;
	conversationId: string | null;
}

export type PostOutcome =
	| { kind: 'delivered'; statusCode: number; message?: PostedMessage }
	| {
			kind: 'failed';
			statusCode: number | null;
			reason: DeliveryErrorReason;
			retryable: boolean;
			retryAfterSeconds: number | null;
			/** The receiver wants nothing more, ever. */
			gone: boolean;
	  };

export type Failure = Extract<PostOutcome, { kind: 'failed' }>;

export function failure(
	reason: DeliveryErrorReason,
	details: Partial<Omit<Failure, 'kind' | 'reason'>> = {}
): Failure {
	return {
		kind: 'failed',
		reason,
		statusCode: null,
		retryable: true,
		retryAfterSeconds: null,
		gone: false,
		...details
	};
}

export interface Transport {
	enabled: boolean;
	allow: readonly AllowEntry[];
	pinnedAddress?: PinnedAddress;
	lookup?: LookupAll;
}

export interface PostInput extends Transport {
	method?: 'POST' | 'PUT';
	url: string;
	body: string;
	contentType: string;
	headers: Record<string, string>;
	maxAnswerBytes?: number;
	timeoutMs?: number;
}

interface Answer {
	kind: 'answer';
	statusCode: number;
	retryAfterSeconds: number | null;
	/** Read for its known error codes only and never stored: it can echo personal data. */
	body: string;
}

export function parsedJson(body: string): unknown {
	try {
		return JSON.parse(body);
	} catch {
		return null;
	}
}

export async function postEvent(input: PostInput): Promise<PostOutcome> {
	const result = await request(input);
	if (result.kind === 'failed') return result;

	const { statusCode, retryAfterSeconds } = result;
	return statusCode >= 200 && statusCode < 300
		? { kind: 'delivered', statusCode }
		: failure('http_status', { statusCode, retryAfterSeconds, gone: statusCode === 410 });
}

/** Enforces the kill switch and URL validation itself, so no caller can omit them. */
export async function request(input: PostInput): Promise<Answer | Failure> {
	if (!input.enabled) return failure('egress_disabled', { retryable: false });

	// Re-validated on every attempt: the row or the allowlist can change after the save.
	let url: URL;
	try {
		url = validateEndpointUrl(input.url, input.allow);
	} catch (cause) {
		if (cause instanceof EgressDestinationRejected)
			return failure(cause.reason, { retryable: false });
		throw cause;
	}

	let pinned: PinnedAddress;
	try {
		pinned = input.pinnedAddress ?? (await resolveDestination(url, input.allow, input.lookup));
	} catch (cause) {
		if (cause instanceof EgressDestinationRejected)
			return cause.reason === 'network'
				? failure('network')
				: failure('destination_denied', { retryable: false });
		throw cause;
	}

	const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
	const payload = Buffer.from(input.body, 'utf8');

	return new Promise<Answer | Failure>((resolve) => {
		const clientRequest = send({
			protocol: url.protocol,
			hostname: url.hostname,
			port: pinned.port,
			path: `${url.pathname}${url.search}`,
			method: input.method ?? 'POST',
			headers: {
				...input.headers,
				'content-type': input.contentType,
				'content-length': payload.byteLength
			},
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
		const settle = (outcome: Answer | Failure) => {
			if (settled) return;
			settled = true;
			clearTimeout(deadline);
			clientRequest.destroy();
			resolve(outcome);
		};

		// Node's own `timeout` starts again with every byte.
		let atDeadline = () => settle(failure('timeout'));
		const deadline = setTimeout(() => atDeadline(), input.timeoutMs ?? EGRESS_TIMEOUT_MS);

		clientRequest.on('response', (response) => {
			const statusCode = response.statusCode ?? 0;

			if (statusCode >= 300 && statusCode < 400) {
				settle(failure('redirect_refused', { statusCode }));
				return;
			}

			// Counted as it arrives: buffering first is what a huge response exploits.
			const chunks: Buffer[] = [];
			let seen = 0;
			response.on('data', (chunk: Buffer) => {
				seen += chunk.byteLength;
				if (seen > (input.maxAnswerBytes ?? MAX_RESPONSE_BYTES)) response.destroy();
				else chunks.push(chunk);
			});

			const finish = () => {
				if (settled) return;
				settle({
					kind: 'answer',
					statusCode,
					retryAfterSeconds: parseRetryAfter(response.headers['retry-after']),
					body: Buffer.concat(chunks).toString('utf8')
				});
			};

			atDeadline = finish;
			response.on('end', finish);
			// destroy() ends the stream without 'end'.
			response.on('close', finish);
		});

		clientRequest.on('error', () => settle(failure('network')));

		clientRequest.end(payload);
	});
}
