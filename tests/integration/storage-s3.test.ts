import { AwsClient } from 'aws4fetch';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageError, verifyStorage, type StorageAdapter } from '../../src/lib/server/storage';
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

async function rawPut(path: string): Promise<void> {
	const client = new AwsClient({
		accessKeyId: process.env.TEST_S3_ACCESS_KEY!,
		secretAccessKey: process.env.TEST_S3_SECRET_KEY!,
		service: 's3',
		region: process.env.TEST_S3_REGION!
	});
	const response = await client.fetch(
		`${process.env.TEST_S3_ENDPOINT}/${process.env.TEST_S3_STORAGE_BUCKET}/${path}`,
		{ method: 'PUT', body: 'x' }
	);
	if (!response.ok) throw new Error(`raw put failed: ${response.status}`);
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

	it('lists the keys under its prefix, page by page, and nothing else', async () => {
		const prefix = `tc-list-${newStorageKey().slice(6, 14)}`;
		const storage = createS3Storage(config({ prefix }), { listPageSize: 2 });
		const keys = [newStorageKey(), newStorageKey(), newStorageKey()].sort();
		for (const key of keys) await storage.put(key, new Uint8Array([1]));
		// Neither is this store's: one outside the prefix, one with no key's shape.
		await createS3Storage(config()).put(newStorageKey(), new Uint8Array([1]));
		await rawPut(`${prefix}/notes.txt`);

		const listed: string[] = [];
		for await (const object of storage.list()) listed.push(object.key);

		expect(listed).toEqual(keys);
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

	it('names the system code of a connection failure, and nothing else of it', async () => {
		// undici's own error says only `fetch failed`; the reason is in `cause`.
		const unresolved: typeof fetch = async () => {
			throw new TypeError('fetch failed', {
				cause: Object.assign(new Error('getaddrinfo ENOTFOUND private-host.internal'), {
					code: 'ENOTFOUND'
				})
			});
		};

		const error = await createS3Storage(config(), { fetch: unresolved, retryDelayMs: 0 })
			.stat(newStorageKey())
			.catch((cause: unknown) => cause);

		expect(error).toMatchObject({ status: 'network', code: 'ENOTFOUND' });
		expect((error as Error).message).toBe('Storage stat failed: network (ENOTFOUND)');
	});

	it('gives a large upload longer than the timeout to be sent', async () => {
		// The wait for a PUT's response headers includes sending its body, so a
		// flat timeout fails a large upload on a slow link that is still moving.
		const answersLate: typeof fetch = (_input, init) =>
			new Promise((resolve, reject) => {
				const timer = setTimeout(() => resolve(new Response(null, { status: 200 })), 150);
				init?.signal?.addEventListener('abort', () => {
					clearTimeout(timer);
					reject(init.signal!.reason);
				});
			});
		const storage = createS3Storage(config(), {
			fetch: answersLate,
			timeoutMs: 50,
			retryDelayMs: 0
		});

		// 512 KiB earns half a second on top of the timeout.
		await expect(storage.put(newStorageKey(), new Uint8Array(512 * 1024))).resolves.toBeDefined();
		await expect(storage.stat(newStorageKey())).rejects.toMatchObject({ status: 'timeout' });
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

describe('S3 storage retries', () => {
	/** Answers each call with the next response in turn, counting the calls. */
	function sequence(...answers: Array<Response | Error>): {
		fetch: typeof fetch;
		calls: () => number;
	} {
		let calls = 0;
		return {
			fetch: async () => {
				const answer = answers[Math.min(calls++, answers.length - 1)]!;
				if (answer instanceof Error) throw answer;
				return answer.clone();
			},
			calls: () => calls
		};
	}

	it('retries a transient server error', async () => {
		const fake = sequence(
			new Response(null, { status: 503 }),
			new Response(null, { status: 200, headers: { 'content-length': '4' } })
		);
		const storage = createS3Storage(config(), { fetch: fake.fetch, retryDelayMs: 0 });

		expect(await storage.stat(newStorageKey())).toEqual({ size: 4 });
		expect(fake.calls()).toBe(2);
	});

	it('retries a connection failure', async () => {
		const fake = sequence(new TypeError('fetch failed'), new Response(null, { status: 204 }));
		const storage = createS3Storage(config(), { fetch: fake.fetch, retryDelayMs: 0 });

		await expect(storage.delete(newStorageKey())).resolves.toBeUndefined();
		expect(fake.calls()).toBe(2);
	});

	it('gives up after three attempts', async () => {
		const fake = sequence(new Response(null, { status: 503 }));
		const storage = createS3Storage(config(), { fetch: fake.fetch, retryDelayMs: 0 });

		await expect(storage.delete(newStorageKey())).rejects.toMatchObject({
			operation: 'delete',
			status: 503
		});
		expect(fake.calls()).toBe(3);
	});

	it('does not retry a refusal', async () => {
		const fake = sequence(new Response(null, { status: 403 }));
		const storage = createS3Storage(config(), { fetch: fake.fetch, retryDelayMs: 0 });

		await expect(storage.stat(newStorageKey())).rejects.toMatchObject({ status: 403 });
		expect(fake.calls()).toBe(1);
	});
});

describe('verifyStorage', () => {
	it('passes against a reachable bucket and leaves nothing behind', async () => {
		const storage = createS3Storage(config());
		const written: string[] = [];
		const recording: StorageAdapter = {
			...storage,
			put: (key, data) => (written.push(key), storage.put(key, data))
		};

		await verifyStorage(recording, config().bucket);

		expect(written).toHaveLength(1);
		expect(await storage.stat(written[0]!)).toBeNull();
	});

	it('fails for a bucket that does not exist, naming it', async () => {
		await expect(
			verifyStorage(createS3Storage(config({ bucket: 'no-such-bucket' })), 'no-such-bucket')
		).rejects.toThrow(/"no-such-bucket".*404/);
	});

	it('fails for a wrong secret without echoing it', async () => {
		const error = await verifyStorage(
			createS3Storage(config({ secretAccessKey: 'wrong-secret-value' })),
			config().bucket
		).then(
			() => {
				throw new Error('verifyStorage accepted a wrong secret');
			},
			(cause: unknown) => cause as Error
		);

		expect(error.message).toMatch(/403/);
		expect(error.message).not.toContain('wrong-secret-value');
	});
});

describe('getStorage', () => {
	// Restored, so nothing later in this worker reads a configuration it never set.
	afterEach(() => vi.unstubAllEnvs());

	it('uses the bucket when STORAGE_S3_BUCKET is set', async () => {
		// Vitest isolates each file's modules, and this file has not called
		// getConfig() or getStorage() before, so the memoised singletons are
		// built from the environment set here.
		for (const [name, value] of Object.entries({
			DATABASE_URL: process.env.TEST_DATABASE_URL,
			BASE_URL: 'https://trust.example.com',
			LOCALES: 'de,en',
			DEFAULT_LOCALE: 'de',
			OIDC_ISSUER: 'https://idp.example.com',
			OIDC_CLIENT_ID: 'trust-center',
			OIDC_CLIENT_SECRET: 'secret',
			OIDC_ADMIN_GROUP: 'trust-center-admins',
			STORAGE_DIR: '/nonexistent/should-not-be-used',
			STORAGE_S3_BUCKET: process.env.TEST_S3_STORAGE_BUCKET,
			STORAGE_S3_REGION: process.env.TEST_S3_REGION,
			STORAGE_S3_ENDPOINT: process.env.TEST_S3_ENDPOINT,
			STORAGE_S3_ACCESS_KEY_ID: process.env.TEST_S3_ACCESS_KEY,
			STORAGE_S3_SECRET_ACCESS_KEY: process.env.TEST_S3_SECRET_KEY,
			STORAGE_S3_PREFIX: 'selected'
		})) {
			vi.stubEnv(name, value);
		}
		const { getStorage } = await import('../../src/lib/server/storage');
		const key = newStorageKey();

		await getStorage().put(key, new Uint8Array([5]));

		expect((await rawGet(`selected/${key}`)).status).toBe(200);
	});
});
