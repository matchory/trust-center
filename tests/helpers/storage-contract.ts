import { describe, expect, it } from 'vitest';
import { newStorageKey } from '../../src/lib/server/storage/local';
import type { StorageAdapter } from '../../src/lib/server/storage';

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) chunks.push(chunk);
	return Buffer.concat(chunks);
}

/**
 * What every storage backend promises its callers. The download routes, the
 * purge and the mail queue rely on these behaviours without knowing which
 * backend is configured, so each backend runs the same cases.
 */
export function storageContract(name: string, make: () => StorageAdapter): void {
	describe(name, () => {
		it('round-trips bytes and reports size and digest', async () => {
			const storage = make();
			const key = newStorageKey();
			const data = new TextEncoder().encode('%PDF-1.7 pretend document');

			const stored = await storage.put(key, data);

			expect(stored.key).toBe(key);
			expect(stored.size).toBe(data.byteLength);
			expect(stored.sha256).toMatch(/^[0-9a-f]{64}$/);

			expect(await collect(await storage.stream(key))).toEqual(Buffer.from(data));
		});

		it('computes the sha256 of the bytes it stored', async () => {
			const stored = await make().put(newStorageKey(), new TextEncoder().encode('abc'));
			// The published SHA-256 test vector for "abc" (FIPS 180-2, appendix B.1).
			expect(stored.sha256).toBe(
				'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
			);
		});

		it('reports the size of a stored object and null for an absent one', async () => {
			const storage = make();
			const key = newStorageKey();
			await storage.put(key, new Uint8Array([1, 2, 3]));

			expect(await storage.stat(key)).toEqual({ size: 3 });
			expect(await storage.stat(newStorageKey())).toBeNull();
		});

		it('deletes an object and tolerates deleting an absent one', async () => {
			const storage = make();
			const key = newStorageKey();
			await storage.put(key, new Uint8Array([1]));

			await storage.delete(key);
			expect(await storage.stat(key)).toBeNull();
			await expect(storage.delete(key)).resolves.toBeUndefined();
		});

		it('refuses a key that did not come from newStorageKey', async () => {
			// Traversal is impossible by construction rather than by sanitising:
			// the shape check runs before any path is joined or URL is built.
			const storage = make();
			for (const key of [
				'../../etc/passwd',
				'ab/cd/../../../etc/passwd',
				'plain.pdf',
				'/abs/path'
			]) {
				await expect(storage.stat(key)).rejects.toThrow(/storage key/i);
				await expect(storage.stream(key)).rejects.toThrow(/storage key/i);
				await expect(storage.put(key, new Uint8Array([1]))).rejects.toThrow(/storage key/i);
				await expect(storage.delete(key)).rejects.toThrow(/storage key/i);
			}
		});

		it('lists a stored object with the time it was written', async () => {
			const storage = make();
			const key = newStorageKey();
			const before = Date.now();
			await storage.put(key, new Uint8Array([1]));

			let found: { key: string; modifiedAt: Date } | undefined;
			for await (const object of storage.list()) {
				if (object.key === key) found = object;
			}

			expect(found).toBeDefined();
			// Seconds, not milliseconds: S3 reports whole seconds, a filesystem
			// its own granularity.
			expect(Math.abs(found!.modifiedAt.getTime() - before)).toBeLessThan(60_000);
		});

		it('reports a missing object as a typed error', async () => {
			await expect(make().stream(newStorageKey())).rejects.toThrow(/not found/i);
		});
	});
}
