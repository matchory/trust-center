import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import {
	StorageObjectNotFound,
	type ListedObject,
	type StorageAdapter,
	type StoredObject
} from './index';

const SHARD = /^[0-9a-f]{2}$/;

const KEY_PATTERN =
	/^[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Opaque and sharded two levels deep, so a directory never accumulates more
 * entries than a filesystem enjoys. Derived from a UUID rather than from the
 * uploaded filename: a key carries no information about its contents, and
 * nothing an operator or a visitor supplies ever reaches a path.
 */
export function newStorageKey(): string {
	const id = randomUUID();
	return `${id.slice(0, 2)}/${id.slice(2, 4)}/${id}`;
}

export function isStorageKey(key: string): boolean {
	return KEY_PATTERN.test(key);
}

export function assertKey(key: string): void {
	if (!isStorageKey(key)) {
		throw new Error(`Invalid storage key: ${JSON.stringify(key)}`);
	}
}

export function createLocalStorage(rootDir: string): StorageAdapter {
	const root = resolve(rootDir);
	const pathFor = (key: string) => join(root, key);

	return {
		async put(key: string, data: Uint8Array): Promise<StoredObject> {
			assertKey(key);
			const path = pathFor(key);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, data);

			return {
				key,
				size: data.byteLength,
				sha256: createHash('sha256').update(data).digest('hex')
			};
		},

		async stream(key: string): Promise<ReadableStream<Uint8Array>> {
			assertKey(key);
			if ((await this.stat(key)) === null) throw new StorageObjectNotFound(key);

			return Readable.toWeb(
				createReadStream(pathFor(key))
			) as unknown as ReadableStream<Uint8Array>;
		},

		async stat(key: string): Promise<{ size: number } | null> {
			assertKey(key);
			try {
				return { size: (await stat(pathFor(key))).size };
			} catch {
				return null;
			}
		},

		async delete(key: string): Promise<void> {
			assertKey(key);
			await rm(pathFor(key), { force: true });
		},

		/** One shard directory at a time, in key order. */
		async *list(): AsyncIterable<ListedObject> {
			for (const first of await shards(root)) {
				for (const second of await shards(join(root, first))) {
					const names = await readdir(join(root, first, second)).catch(() => []);
					for (const name of names.sort()) {
						const key = `${first}/${second}/${name}`;
						if (!KEY_PATTERN.test(key)) continue;
						const info = await stat(pathFor(key)).catch(() => null);
						if (info?.isFile()) yield { key, modifiedAt: info.mtime };
					}
				}
			}
		}
	};
}

/** The two-hex-digit directories under `dir`, sorted; none when it is missing. */
async function shards(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	return entries
		.filter((entry) => entry.isDirectory() && SHARD.test(entry.name))
		.map((entry) => entry.name)
		.sort();
}
