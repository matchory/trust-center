import { getConfig } from '../config';
import type { StorageAdapter } from './adapter';
import { createLocalStorage, newStorageKey } from './local';
import { createS3Storage } from './s3';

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

export * from './adapter';
export { createLocalStorage, newStorageKey } from './local';
