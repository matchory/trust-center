import { getConfig } from '../config';
import { createLocalStorage, newStorageKey } from './local';
import { createS3Storage } from './s3';

export interface StoredObject {
	key: string;
	size: number;
	/** Lowercase hex. Used as the download ETag and as tamper evidence. */
	sha256: string;
}

/** An object as a listing reports it: its key and when it was written, nothing else. */
export interface ListedObject {
	key: string;
	modifiedAt: Date;
}

/**
 * The storage boundary (spec §6.4). Keys are opaque and generated; no method
 * accepts a caller-supplied filename, and no implementation may expose a
 * publicly reachable URL to an object (spec §6.5) — reads happen through the
 * audited download endpoint and nowhere else.
 */
export interface StorageAdapter {
	put(key: string, data: Uint8Array): Promise<StoredObject>;
	stream(key: string): Promise<ReadableStream<Uint8Array>>;
	stat(key: string): Promise<{ size: number } | null>;
	delete(key: string): Promise<void>;
	/**
	 * Every object of this store, read lazily a page at a time, so a large
	 * bucket is never held in memory. Only keys of `newStorageKey`'s shape are
	 * reported: anything else under the directory or the prefix is not this
	 * store's, and so never the storage sweep's to delete.
	 */
	list(): AsyncIterable<ListedObject>;
}

export class StorageObjectNotFound extends Error {
	constructor(key: string) {
		super(`Stored object not found: ${key}`);
		this.name = 'StorageObjectNotFound';
	}
}

/**
 * A backend failure other than a missing object. It carries the operation and
 * the HTTP status (or how the request failed), plus a connection failure's
 * system code, and nothing else: a provider's response body can name buckets,
 * accounts and request ids, and an error message travels into logs that
 * outlive every erasure path.
 */
export class StorageError extends Error {
	constructor(
		readonly operation: 'put' | 'stream' | 'stat' | 'delete' | 'list',
		readonly status: number | 'timeout' | 'network',
		/** For `network`: the system error code, such as `ENOTFOUND`, when there is one. */
		readonly code?: string
	) {
		super(`Storage ${operation} failed: ${status}${code ? ` (${code})` : ''}`);
		this.name = 'StorageError';
	}
}

let cached: StorageAdapter | undefined;

/** Lazy, like getConfig() and getDb(): importing this must not require config. */
export function getStorage(): StorageAdapter {
	const { storageS3, storageDir } = getConfig();
	return (cached ??= storageS3 ? createS3Storage(storageS3) : createLocalStorage(storageDir));
}

/**
 * Writes one byte under a fresh key and deletes it again, so a wrong bucket,
 * region or key stops a deploy instead of waiting to be found at the first
 * upload. A write rather than a `HEAD`: a bucket `HEAD` needs `s3:ListBucket`,
 * and without that permission a `HEAD` on a missing object answers 403, the
 * same as bad credentials. The request path needs only get, put and delete
 * on objects, and this check asks for no more. `storage:sweep` also lists
 * (`s3:ListBucket`); that is not probed here, because a key without it serves
 * every request correctly and only the daily sweep fails, which logs why.
 */
export async function verifyStorage(storage: StorageAdapter, bucket: string): Promise<void> {
	try {
		const { key } = await storage.put(newStorageKey(), new Uint8Array([0]));
		await storage.delete(key);
	} catch (cause) {
		const reason = cause instanceof Error ? cause.message : String(cause);
		throw new Error(`Storage check failed for bucket "${bucket}": ${reason}`, { cause });
	}
}

/**
 * Deletes objects whose rows a committed transaction removed. Never throws:
 * the rows are gone, so the deletion happened whatever the store answers,
 * and an object left behind is one no row names, which the `storage:sweep`
 * job collects. Logged by key alone, which is opaque.
 */
export async function discardObjects(
	storage: StorageAdapter,
	keys: readonly string[]
): Promise<void> {
	for (const key of keys) {
		await storage.delete(key).catch((cause: unknown) => {
			console.error(
				JSON.stringify({
					level: 'warn',
					scope: 'storage',
					message: 'object left for the sweep',
					key,
					error: cause instanceof Error ? cause.message : String(cause)
				})
			);
		});
	}
}

export { createLocalStorage, newStorageKey } from './local';
