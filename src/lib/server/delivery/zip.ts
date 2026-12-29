export interface StoredEntry {
	name: string;
	size: number;
	crc32: number;
	open(): Promise<Iterable<Uint8Array> | AsyncIterable<Uint8Array>>;
}

const LOCAL_BYTES = 30;
const CENTRAL_BYTES = 46;
const END_BYTES = 22;
/** Read by the fields that name the ZIP version a reader needs: 2.0. */
const VERSION = 20;
const UTF8_NAMES = 0x0800;

/**
 * An uncompressed ZIP, written as its files are read. Sizes and checksums come first, in each
 * local header, because some readers refuse an uncompressed entry that carries them behind it.
 */
export function storedZip(
	entries: readonly StoredEntry[],
	at: Date
): { size: number; chunks: () => AsyncGenerator<Uint8Array> } {
	const named = entries.map((entry) => ({
		...entry,
		encoded: new TextEncoder().encode(entry.name)
	}));
	const size = named.reduce(
		(sum, { encoded, size }) => sum + LOCAL_BYTES + CENTRAL_BYTES + 2 * encoded.byteLength + size,
		END_BYTES
	);

	return {
		size,
		async *chunks() {
			const central: Uint8Array[] = [];
			let offset = 0;

			for (const entry of named) {
				const fields = commonFields(entry, at);
				const local = Buffer.alloc(LOCAL_BYTES);
				local.writeUInt32LE(0x04034b50, 0);
				fields.copy(local, 4);
				yield Buffer.concat([local, entry.encoded]);

				const listed = Buffer.alloc(CENTRAL_BYTES);
				listed.writeUInt32LE(0x02014b50, 0);
				listed.writeUInt16LE(VERSION, 4);
				fields.copy(listed, 6);
				listed.writeUInt32LE(offset, 42);
				central.push(listed, entry.encoded);

				let sent = 0;
				for await (const chunk of await entry.open()) {
					sent += chunk.byteLength;
					if (sent > entry.size) break;
					yield chunk;
				}
				if (sent !== entry.size) throw new Error('A file changed while its archive was sent.');
				offset += LOCAL_BYTES + entry.encoded.byteLength + entry.size;
			}

			const directory = Buffer.concat(central);
			const end = Buffer.alloc(END_BYTES);
			end.writeUInt32LE(0x06054b50, 0);
			end.writeUInt16LE(named.length, 8);
			end.writeUInt16LE(named.length, 10);
			end.writeUInt32LE(directory.byteLength, 12);
			end.writeUInt32LE(offset, 16);
			yield Buffer.concat([directory, end]);
		}
	};
}

/** The 26 bytes both headers of an entry share. */
function commonFields(
	entry: { size: number; crc32: number; encoded: Uint8Array },
	at: Date
): Buffer {
	const fields = Buffer.alloc(26);
	fields.writeUInt16LE(VERSION, 0);
	fields.writeUInt16LE(UTF8_NAMES, 2);
	fields.writeUInt16LE(
		(at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1),
		6
	);
	fields.writeUInt16LE(
		((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
		8
	);
	fields.writeUInt32LE(entry.crc32, 10);
	fields.writeUInt32LE(entry.size, 14);
	fields.writeUInt32LE(entry.size, 18);
	fields.writeUInt16LE(entry.encoded.byteLength, 22);
	return fields;
}
