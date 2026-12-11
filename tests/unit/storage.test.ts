import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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

describe('local storage listing', () => {
	it('lists only what has the shape of a key, in key order', async () => {
		// A file an operator left in the volume is not the store's to report,
		// and so never the sweep's to delete.
		const own = await mkdtemp(join(tmpdir(), 'tc-storage-list-'));
		const local = createLocalStorage(own);
		const keys = [newStorageKey(), newStorageKey(), newStorageKey()].sort();
		for (const key of keys) await local.put(key, new Uint8Array([1]));
		await writeFile(join(own, 'notes.txt'), 'x');
		await mkdir(join(own, 'ab', 'cd'), { recursive: true });
		await writeFile(join(own, 'ab', 'cd', 'not-a-key'), 'x');

		const listed: string[] = [];
		for await (const object of local.list()) listed.push(object.key);

		expect(listed).toEqual(keys);
		await rm(own, { recursive: true, force: true });
	});
});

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
