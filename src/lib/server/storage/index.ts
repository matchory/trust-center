import { getConfig } from '../config';
import { createLocalStorage, newStorageKey } from './local';
import { createS3Storage } from './s3';

export interface StoredObject {
	key: string;
	size: number;
	sha256: string;
}

export interface ListedObject {
	key: string;
	modifiedAt: Date;
}

/** No implementation may expose a public URL: every read goes through the audited endpoints. */
export interface StorageAdapter {
	put(key: string, data: Uint8Array): Promise<StoredObject>;
	stream(key: string): Promise<ReadableStream<Uint8Array>>;
	stat(key: string): Promise<{ size: number } | null>;
	delete(key: string): Promise<void>;
	/** Other keys are not ours, so never the sweep's to delete. */
	list(): AsyncIterable<ListedObject>;
}

export class StorageObjectNotFound extends Error {
	constructor(key: string) {
		super(`Stored object not found: ${key}`);
		this.name = 'StorageObjectNotFound';
	}
}

/** Never the provider's response body, which can name buckets and accounts. */
export class StorageError extends Error {
	constructor(
		readonly operation: 'put' | 'stream' | 'stat' | 'delete' | 'list',
		readonly status: number | 'timeout' | 'network',
		readonly code?: string
	) {
		super(`Storage ${operation} failed: ${status}${code ? ` (${code})` : ''}`);
		this.name = 'StorageError';
	}
}

let cached: StorageAdapter | undefined;

export function getStorage(): StorageAdapter {
	const { storageS3, storageDir } = getConfig();
	return (cached ??= storageS3 ? createS3Storage(storageS3) : createLocalStorage(storageDir));
}

// A write, not a `HEAD`: without `s3:ListBucket` a missing object answers 403, like bad
// credentials.
export async function verifyStorage(storage: StorageAdapter, bucket: string): Promise<void> {
	try {
		const { key } = await storage.put(newStorageKey(), new Uint8Array([0]));
		await storage.delete(key);
	} catch (cause) {
		const reason = cause instanceof Error ? cause.message : String(cause);
		throw new Error(`Storage check failed for bucket "${bucket}": ${reason}`, { cause });
	}
}

/** Never throws: the rows are already gone, and `storage:sweep` collects what is left behind. */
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
