import type { Readable } from 'node:stream';
import JSZip from 'jszip';

/** Not a zip this server will open: unreadable, or one of more parts than the format has. */
export class ZipRefused extends Error {}

/** The archive unpacks to more than its caller allows, in bytes or in markup. */
export class ZipTooLarge extends Error {}

export interface ZipBounds {
	maxEntries: number;
	/** Inflated bytes, all entries together. */
	maxBytes: number;
	/** Every `<` and `=` across all entries, for a parser whose cost follows nodes, not bytes. */
	maxMarkup?: number;
}

const LT = 0x3c;
const EQ = 0x3d;

/**
 * Inflates every entry once, counting what it really unpacks to and aborting past the bounds.
 * The sizes a zip declares are the attacker's to choose, so they are not read.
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
	let markup = 0;
	for (const entry of entries) {
		await new Promise<void>((resolve, reject) => {
			const stream = entry.nodeStream();
			const refuse = (message: string) => {
				(stream as Readable).destroy();
				reject(new ZipTooLarge(message));
			};
			stream.on('data', (chunk: Buffer) => {
				total += chunk.length;
				if (total > bounds.maxBytes) return refuse('too large once unpacked');
				if (bounds.maxMarkup === undefined) return;
				for (const byte of chunk) if (byte === LT || byte === EQ) markup++;
				if (markup > bounds.maxMarkup) refuse('too much markup once unpacked');
			});
			stream.on('end', resolve);
			stream.on('error', reject);
		});
	}
	return zip;
}
