import { createHash } from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import type { S3StorageConfig } from '../config/parse';
import {
	StorageError,
	StorageObjectNotFound,
	type StorageAdapter,
	type StoredObject
} from './index';
import { assertKey } from './local';

const TIMEOUT_MS = 30_000;
/**
 * A PUT's timeout grows by one second per MiB of body, because the wait for
 * its response headers includes sending the body. A flat 30 s failed every
 * upload over 30 MiB on a link to the store slower than 1 MiB/s.
 */
const UPLOAD_BYTES_PER_MS = (1024 * 1024) / 1000;
const ATTEMPTS = 3;
const RETRY_DELAY_MS = 200;

type Operation = StorageError['operation'];

export interface S3StorageOptions {
	/** Injected in tests only; production passes nothing and uses global fetch. */
	fetch?: typeof fetch;
	timeoutMs?: number;
	/** The wait before the first retry, doubled for each one after. */
	retryDelayMs?: number;
}

/**
 * Storage in an S3-compatible bucket. Every object is read through the audited
 * download endpoints like a local one, so this never signs a URL for anyone
 * else to use, and the bucket must not be public.
 *
 * Only object Get, Put and Delete are used: `stat` is a `HEAD` on the object,
 * never a listing. The docs still recommend `s3:ListBucket`, because without it
 * AWS answers a missing object with 403, which this cannot tell from bad keys.
 */
export function createS3Storage(
	config: S3StorageConfig,
	options: S3StorageOptions = {}
): StorageAdapter {
	const client = new AwsClient({
		accessKeyId: config.accessKeyId,
		secretAccessKey: config.secretAccessKey,
		service: 's3',
		region: config.region
	});
	const doFetch = options.fetch ?? fetch;
	const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
	const retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
	// Path-style for a configured endpoint, because an S3-compatible store on a
	// bare host or an IP has no virtual-hosted form to resolve.
	const origin = config.endpoint
		? `${config.endpoint.replace(/\/+$/, '')}/${config.bucket}`
		: `https://${config.bucket}.s3.${config.region}.amazonaws.com`;
	const base = config.prefix ? `${origin}/${config.prefix}` : origin;

	/**
	 * The timeout covers waiting for the response headers and is cleared once
	 * they arrive. `AbortSignal.timeout` would stay armed for the whole body and
	 * cut off a large download to a slow client mid-file.
	 */
	async function attempt(
		operation: Operation,
		url: string,
		init: { method: string; body?: Uint8Array<ArrayBuffer> }
	): Promise<Response> {
		// Signed per attempt, so a retry never reuses a signature or a consumed request.
		const signed = await client.sign(url, init);
		const controller = new AbortController();
		const uploadMs = (init.body?.byteLength ?? 0) / UPLOAD_BYTES_PER_MS;
		const timer = setTimeout(() => controller.abort(), timeoutMs + uploadMs);

		try {
			return await doFetch(signed, { signal: controller.signal });
		} catch (cause) {
			const name = cause instanceof Error ? cause.name : '';
			if (name === 'TimeoutError' || name === 'AbortError') {
				throw new StorageError(operation, 'timeout');
			}
			throw new StorageError(operation, 'network', systemCode(cause));
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * Retries what a remote store does transiently: a timeout, a dropped
	 * connection, a 5xx or a 429 (S3's SlowDown is a 503). Local disk almost
	 * never failed, and callers were written against that: a document's objects
	 * are removed after the transaction that deleted their rows has committed,
	 * so one transient answer would leave an object nothing refers to until the
	 * storage sweep finds it. Every operation here is safe to repeat, because a key is written once
	 * and never reused. A 4xx is an answer, not a hiccup, and is returned at once.
	 */
	async function send(
		operation: Operation,
		key: string,
		init: { method: string; body?: Uint8Array<ArrayBuffer> }
	): Promise<Response> {
		assertKey(key);
		const url = `${base}/${key}`;

		for (let tries = 1; ; tries++) {
			let response: Response;
			try {
				response = await attempt(operation, url, init);
			} catch (cause) {
				if (tries >= ATTEMPTS) throw cause;
				await new Promise((resolve) => setTimeout(resolve, retryDelayMs * 2 ** (tries - 1)));
				continue;
			}

			const transient = response.status >= 500 || response.status === 429;
			if (!transient || tries >= ATTEMPTS) return response;

			await response.body?.cancel().catch(() => {});
			await new Promise((resolve) => setTimeout(resolve, retryDelayMs * 2 ** (tries - 1)));
		}
	}

	/** Drains the body so the connection is released, and keeps none of it. */
	async function fail(operation: Operation, response: Response): Promise<never> {
		await response.body?.cancel().catch(() => {});
		throw new StorageError(operation, response.status);
	}

	return {
		async put(key: string, data: Uint8Array): Promise<StoredObject> {
			const body = new Uint8Array(data);
			const response = await send('put', key, { method: 'PUT', body });
			if (!response.ok) return fail('put', response);
			await response.body?.cancel().catch(() => {});

			return {
				key,
				size: data.byteLength,
				sha256: createHash('sha256').update(data).digest('hex')
			};
		},

		async stream(key: string): Promise<ReadableStream<Uint8Array>> {
			const response = await send('stream', key, { method: 'GET' });
			if (response.status === 404) {
				await response.body?.cancel().catch(() => {});
				throw new StorageObjectNotFound(key);
			}
			if (!response.ok || !response.body) return fail('stream', response);

			return response.body;
		},

		async stat(key: string): Promise<{ size: number } | null> {
			const response = await send('stat', key, { method: 'HEAD' });
			if (response.status === 404) return null;
			if (!response.ok) return fail('stat', response);

			return { size: Number(response.headers.get('content-length') ?? 0) };
		},

		async delete(key: string): Promise<void> {
			const response = await send('delete', key, { method: 'DELETE' });
			await response.body?.cancel().catch(() => {});
			if (!response.ok && response.status !== 404)
				throw new StorageError('delete', response.status);
		}
	};
}

/**
 * The system error code behind a failed fetch, such as `ENOTFOUND`,
 * `ECONNREFUSED` or `CERT_HAS_EXPIRED`: undici throws a bare `fetch failed`
 * and puts the reason in `cause`. Only the code is kept, never a message,
 * which can carry a host or a path into the logs.
 */
function systemCode(error: unknown): string | undefined {
	let current = error;
	for (let depth = 0; current instanceof Error && depth < 4; depth++) {
		const code = (current as { code?: unknown }).code;
		if (typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code)) return code;
		current = current.cause;
	}
	return undefined;
}
