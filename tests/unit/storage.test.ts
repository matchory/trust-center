import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import { discardObjects, type StorageAdapter } from '../../src/lib/server/storage';
import { storageContract } from '../helpers/storage-contract';

let root: string;
let storage: StorageAdapter;

beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), 'tc-storage-'));
	storage = createLocalStorage(root);
});

afterAll(async () => {
	await rm(root, { recursive: true, force: true });
});

describe('newStorageKey', () => {
	it('produces a sharded, opaque key', () => {
		expect(newStorageKey()).toMatch(
			/^[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
		);
	});

	it('never repeats', () => {
		const keys = new Set(Array.from({ length: 500 }, () => newStorageKey()));
		expect(keys.size).toBe(500);
	});
});

storageContract('local storage', () => storage);

describe('discardObjects', () => {
	it('tries every key, and a store that refuses fails nothing', async () => {
		// Called after the rows' transaction committed: the deletion has
		// happened, and what the store leaves is the sweep's.
		const tried: string[] = [];
		const refusing: StorageAdapter = {
			...storage,
			delete: (key) => {
				tried.push(key);
				return Promise.reject(new Error('store unavailable'));
			}
		};
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const keys = [newStorageKey(), newStorageKey()];

		try {
			await expect(discardObjects(refusing, keys)).resolves.toBeUndefined();
			expect(tried).toEqual(keys);
			expect(log).toHaveBeenCalledTimes(2);
			expect(JSON.parse(String(log.mock.calls[0]![0]))).toMatchObject({ key: keys[0] });
		} finally {
			log.mockRestore();
		}
	});
});
