import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import type { StorageAdapter } from '../../src/lib/server/storage';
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
