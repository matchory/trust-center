import type { Readable } from 'node:stream';
import JSZip from 'jszip';

/** Not a zip this server will open: unreadable, or one of more parts than the format has. */
export class ZipRefused extends Error {}

/** The archive unpacks to more than its caller allows. */
export class ZipTooLarge extends Error {}

export interface ZipBounds {
	maxEntries: number;
	/** Inflated bytes, all entries together. */
	maxBytes: number;
}

/**
 * Inflates every entry once, counting what it really unpacks to and aborting
 * past the bounds, before a library that inflates whole entries into memory is
 * handed the archive. The sizes a zip declares are the attacker's to choose, so
 * they are not read. The opened archive is returned for a caller that has
 * more to check in it; each entry inflates again when read, inside the bounds
 * just proved.
 */
export async function inflateWithinBounds(bytes: Uint8Array, bounds: ZipBounds): Promise<JSZip> {
	let zip: JSZip;
	try {
		zip = await JSZip.loadAsync(bytes);
	} catch {
		throw new ZipRefused('this is not a zip archive');
	}
	const entries = Object.values(zip.files).filter((entry) => !entry.dir);
	if (entries.length > bounds.maxEntries) throw new ZipRefused('too many parts');
	let total = 0;
	for (const entry of entries) {
		await new Promise<void>((resolve, reject) => {
			const stream = entry.nodeStream();
			const refuse = (message: string) => {
				(stream as Readable).destroy();
				reject(new ZipTooLarge(message));
			};
			stream.on('data', (chunk: Buffer) => {
				total += chunk.length;
				if (total > bounds.maxBytes) refuse('too large once unpacked');
			});
			stream.on('end', resolve);
			stream.on('error', reject);
		});
	}
	return zip;
}
