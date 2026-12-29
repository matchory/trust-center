import JSZip from 'jszip';

/** Every entry of an archive by name, in the order the archive lists them. */
export async function unzip(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
	const zip = await JSZip.loadAsync(bytes);
	const entries: Record<string, Uint8Array> = {};
	for (const [name, entry] of Object.entries(zip.files)) {
		entries[name] = await entry.async('uint8array');
	}
	return entries;
}

/** What the archive's directory says of each entry, in its order. */
export function storedEntries(bytes: Uint8Array) {
	const zip = Buffer.from(bytes);
	const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
	const entries = [];
	let at = zip.readUInt32LE(end + 16);
	for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
		const nameBytes = zip.readUInt16LE(at + 28);
		entries.push({
			name: zip.toString('utf8', at + 46, at + 46 + nameBytes),
			method: zip.readUInt16LE(at + 10),
			time: zip.readUInt16LE(at + 12),
			date: zip.readUInt16LE(at + 14),
			crc32: zip.readUInt32LE(at + 16),
			compressed: zip.readUInt32LE(at + 20),
			size: zip.readUInt32LE(at + 24)
		});
		at += 46 + nameBytes + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
	}
	return entries;
}
