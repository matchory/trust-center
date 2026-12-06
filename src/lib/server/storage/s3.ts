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

type Operation = StorageError['operation'];

export interface S3StorageOptions {
	/** Injected in tests only; production passes nothing and uses global fetch. */
	fetch?: typeof fetch;
	timeoutMs?: number;
}

/**
 * Storage in an S3-compatible bucket. Every object is read through the audited
 * download endpoints like a local one, so this never signs a URL for anyone
 * else to use, and the bucket must not be public.
 *
 * Only object Get, Put and Delete are used: `stat` is a `HEAD` on the object,
 * never a listing, so the keys need no `s3:ListBucket`.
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
	async function send(
		operation: Operation,
		key: string,
		init: { method: string; body?: Uint8Array<ArrayBuffer> }
	): Promise<Response> {
		assertKey(key);
		const signed = await client.sign(`${base}/${key}`, init);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);

		try {
			return await doFetch(signed, { signal: controller.signal });
		} catch (cause) {
			const name = cause instanceof Error ? cause.name : '';
			throw new StorageError(
				operation,
				name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network'
			);
		} finally {
			clearTimeout(timer);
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
