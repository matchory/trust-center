import { AwsClient } from 'aws4fetch';
import { describe, expect, it, vi } from 'vitest';
import { StorageError } from '../../src/lib/server/storage';
import { newStorageKey } from '../../src/lib/server/storage/local';
import { createS3Storage } from '../../src/lib/server/storage/s3';
import type { S3StorageConfig } from '../../src/lib/server/config/parse';
import { storageContract } from '../helpers/storage-contract';

function config(overrides: Partial<S3StorageConfig> = {}): S3StorageConfig {
	return {
		bucket: process.env.TEST_S3_STORAGE_BUCKET!,
		region: process.env.TEST_S3_REGION!,
		endpoint: process.env.TEST_S3_ENDPOINT!,
		accessKeyId: process.env.TEST_S3_ACCESS_KEY!,
		secretAccessKey: process.env.TEST_S3_SECRET_KEY!,
		prefix: undefined,
		...overrides
	};
}

/** Reads the bucket directly, signed, so a test sees what was really written. */
async function rawGet(path: string): Promise<Response> {
	const client = new AwsClient({
		accessKeyId: process.env.TEST_S3_ACCESS_KEY!,
		secretAccessKey: process.env.TEST_S3_SECRET_KEY!,
		service: 's3',
		region: process.env.TEST_S3_REGION!
	});
	return client.fetch(
		`${process.env.TEST_S3_ENDPOINT}/${process.env.TEST_S3_STORAGE_BUCKET}/${path}`
	);
}

function capturing(urls: string[]): typeof fetch {
	return async (input) => {
		urls.push(new Request(input).url);
		return new Response(null, { status: 404 });
	};
}

storageContract('S3 storage against MinIO', () => createS3Storage(config()));

describe('S3 storage specifics', () => {
	it('writes under the configured prefix', async () => {
		const key = newStorageKey();
		await createS3Storage(config({ prefix: 'tc' })).put(key, new Uint8Array([7]));

		const prefixed = await rawGet(`tc/${key}`);
		expect(prefixed.status).toBe(200);
		expect(new Uint8Array(await prefixed.arrayBuffer())).toEqual(new Uint8Array([7]));
		expect((await rawGet(key)).status).toBe(404);
	});

	it('signs the same URL whether or not the endpoint ends in a slash', async () => {
		const urls: string[] = [];
		const key = newStorageKey();
		await createS3Storage(config({ endpoint: 'http://minio:9000/' }), {
			fetch: capturing(urls)
		}).stat(key);
		await createS3Storage(config({ endpoint: 'http://minio:9000' }), {
			fetch: capturing(urls)
		}).stat(key);

		expect(urls[0]).toBe(urls[1]);
		expect(urls[0]).toBe(`http://minio:9000/${process.env.TEST_S3_STORAGE_BUCKET}/${key}`);
	});

	it('addresses AWS virtual-hosted when no endpoint is set', async () => {
		const urls: string[] = [];
		const key = newStorageKey();
		await createS3Storage(
			config({ endpoint: undefined, region: 'eu-central-1', bucket: 'docs', prefix: 'p' }),
			{ fetch: capturing(urls) }
		).stat(key);

		expect(urls).toEqual([`https://docs.s3.eu-central-1.amazonaws.com/p/${key}`]);
	});

	it('makes no request for a refused key', async () => {
		const spy = vi.fn<typeof fetch>();
		const storage = createS3Storage(config(), { fetch: spy });

		await expect(storage.stat('../etc/passwd')).rejects.toThrow(/storage key/i);
		expect(spy).not.toHaveBeenCalled();
	});

	it('keeps the provider body out of the error', async () => {
		const failing: typeof fetch = async () =>
			new Response('<Error>PROVIDER-SECRET-TEXT</Error>', { status: 500 });

		const error = await createS3Storage(config(), { fetch: failing })
			.put(newStorageKey(), new Uint8Array([1]))
			.catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(StorageError);
		expect(error).toMatchObject({ operation: 'put', status: 500 });
		expect((error as Error).message).not.toContain('PROVIDER-SECRET-TEXT');
	});

	it('reports a request that never answers as a timeout', async () => {
		const hang: typeof fetch = (_input, init) =>
			new Promise((_, reject) => {
				init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
			});

		await expect(
			createS3Storage(config(), { fetch: hang, timeoutMs: 50 }).stat(newStorageKey())
		).rejects.toMatchObject({ operation: 'stat', status: 'timeout' });
	});

	it('reports a connection failure as a network error', async () => {
		const refused: typeof fetch = async () => {
			throw new TypeError('fetch failed');
		};

		await expect(
			createS3Storage(config(), { fetch: refused }).stat(newStorageKey())
		).rejects.toMatchObject({ operation: 'stat', status: 'network' });
	});

	it('does not abort a body that outlasts the timeout', async () => {
		// Headers arrive at once; the body takes three times the timeout. A
		// download to a slow client is exactly this shape, and must not be cut.
		const slowBody: typeof fetch = async (_input, init) => {
			const signal = init?.signal;
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					signal?.addEventListener('abort', () => controller.error(signal.reason));
					setTimeout(() => {
						controller.enqueue(new Uint8Array([9]));
						controller.close();
					}, 150);
				}
			});
			return new Response(body, { status: 200 });
		};

		const stream = await createS3Storage(config(), { fetch: slowBody, timeoutMs: 50 }).stream(
			newStorageKey()
		);
		const chunks: number[] = [];
		for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) chunks.push(...chunk);

		expect(chunks).toEqual([9]);
	});
});
