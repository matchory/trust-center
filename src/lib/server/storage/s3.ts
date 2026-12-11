import { createHash } from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import type { S3StorageConfig } from '../config/parse';
import {
	StorageError,
	StorageObjectNotFound,
	type ListedObject,
	type StorageAdapter,
	type StoredObject
} from './index';
import { assertKey, isStorageKey } from './local';

const TIMEOUT_MS = 30_000;
/**
 * A PUT's timeout grows by one second per MiB of body, because the wait for
 * its response headers includes sending the body. A flat 30 s failed every
 * upload over 30 MiB on a link to the store slower than 1 MiB/s.
 */
const UPLOAD_BYTES_PER_MS = (1024 * 1024) / 1000;
const ATTEMPTS = 3;
const RETRY_DELAY_MS = 200;
/** S3's own maximum for one listing request. */
const LIST_PAGE_SIZE = 1000;

type Operation = StorageError['operation'];

export interface S3StorageOptions {
	/** Injected in tests only; production passes nothing and uses global fetch. */
	fetch?: typeof fetch;
	timeoutMs?: number;
	/** The wait before the first retry, doubled for each one after. */
	retryDelayMs?: number;
	/** Keys per listing request; smaller in tests, to page through a few. */
	listPageSize?: number;
}

/**
 * Storage in an S3-compatible bucket. Every object is read through the audited
 * download endpoints like a local one, so this never signs a URL for anyone
 * else to use, and the bucket must not be public.
 *
 * Object Get, Put and Delete serve every request: `stat` is a `HEAD` on the
 * object, never a listing. `list` (ListObjectsV2, `s3:ListBucket`) is used by
 * the storage sweep alone; without that permission AWS also answers a missing
 * object with 403, which this cannot tell from bad keys.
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
	const listPrefix = config.prefix ? `${config.prefix}/` : '';
	const listPageSize = options.listPageSize ?? LIST_PAGE_SIZE;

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
		return sendTo(operation, `${base}/${key}`, init);
	}

	async function sendTo(
		operation: Operation,
		url: string,
		init: { method: string; body?: Uint8Array<ArrayBuffer> }
	): Promise<Response> {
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
		},

		/**
		 * ListObjectsV2 under the prefix, one page per request. A listing's
		 * body is read, unlike an error's, but only for the key and the time
		 * of each object; a key without a store key's shape is skipped.
		 */
		async *list(): AsyncIterable<ListedObject> {
			let token: string | undefined;
			do {
				const query = new URLSearchParams({
					'list-type': '2',
					'max-keys': String(listPageSize),
					prefix: listPrefix
				});
				if (token) query.set('continuation-token', token);
				const response = await sendTo('list', `${origin}/?${query}`, { method: 'GET' });
				if (!response.ok) await fail('list', response);
				const page = await response.text();

				for (const [, entry] of page.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
					const key = xmlText(entry!, 'Key')?.slice(listPrefix.length);
					const modified = xmlText(entry!, 'LastModified');
					if (key && modified && isStorageKey(key)) {
						yield { key, modifiedAt: new Date(modified) };
					}
				}
				token =
					xmlText(page, 'IsTruncated') === 'true'
						? xmlText(page, 'NextContinuationToken')
						: undefined;
			} while (token);
		}
	};
}

/** The text of the first `<tag>` in `xml`, with S3's entity escapes undone. */
function xmlText(xml: string, tag: string): string | undefined {
	const match = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);
	return match?.[1]
		?.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&quot;', '"')
		.replaceAll('&apos;', "'")
		.replaceAll('&amp;', '&');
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
