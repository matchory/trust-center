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
