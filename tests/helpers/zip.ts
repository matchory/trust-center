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
