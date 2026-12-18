import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleError } from '../../src/hooks.server';
import { StorageError } from '../../src/lib/server/storage';
import { newStorageKey } from '../../src/lib/server/storage/local';
import { createS3Storage } from '../../src/lib/server/storage/s3';
import { fakeEvent } from '../helpers/hooks';

// A failing bucket's error, the error hook's log line and its response carry none of the
// credentials the request was signed with.
const ACCESS_KEY = 'SENTINELACCESSKEY0000';
const SECRET_KEY = 'Sentinel0storage0secret0do0not0log';

afterEach(() => vi.restoreAllMocks());

function bucket(endpoint: string) {
	return createS3Storage(
		{
			bucket: process.env.TEST_S3_STORAGE_BUCKET!,
			region: process.env.TEST_S3_REGION!,
			endpoint,
			accessKeyId: ACCESS_KEY,
			secretAccessKey: SECRET_KEY,
			prefix: undefined
		},
		{ retryDelayMs: 1, timeoutMs: 2_000 }
	);
}

async function failure(operation: Promise<unknown>): Promise<StorageError> {
	try {
		await operation;
	} catch (error) {
		expect(error).toBeInstanceOf(StorageError);
		return error as StorageError;
	}
	throw new Error('the operation succeeded');
}

function expectNoCredentials(text: string) {
	expect(text).not.toContain(ACCESS_KEY);
	expect(text).not.toContain(SECRET_KEY);
}

describe('a storage failure', () => {
	for (const [how, endpoint, status] of [
		// MinIO refuses the signature: the store answered.
		['refused by the store', () => process.env.TEST_S3_ENDPOINT!, 403],
		// Nothing listens: the store never answered.
		['unreachable', () => 'http://127.0.0.1:9', 'network']
	] as const) {
		it(`${how} carries no credentials into the error, the log line or the response`, async () => {
			const error = await failure(bucket(endpoint()).put(newStorageKey(), new Uint8Array([1])));
			expect(error.status).toBe(status);
			expectNoCredentials(
				[error.message, error.stack, JSON.stringify(error), inspect(error, { depth: 5 })].join('\n')
			);

			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const body = await handleError({
				kind: 'unknown',
				error,
				event: fakeEvent('/de/access/documents/x', '', '/(portal)/access/documents/[fileId]')
			});
			expect(logged).toHaveBeenCalledOnce();
			const line = String(logged.mock.calls[0]![0]);
			expect(JSON.parse(line)).toMatchObject({ status: 500, name: 'StorageError' });
			expectNoCredentials(line);
			expect(Object.keys(body ?? {})).toEqual(['id']);
		});
	}
});
