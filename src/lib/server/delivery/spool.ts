import { mkdtemp, open, rm, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { faultFields } from '../fault.ts';
import { pieces, SEND_CHUNK_BYTES } from './slots.ts';
import type { StoredEntry } from './zip.ts';

/** Per process, over every spool being written or still read. */
export const SPOOL_MAX_BYTES = 1024 * 1024 * 1024;

export type SpooledFile = Pick<StoredEntry, 'size' | 'crc32' | 'open'>;

export interface Spool {
	/** Whether some of it is in memory, because the disk took no more. */
	readonly inMemory: boolean;
	add(bytes: Uint8Array): Promise<SpooledFile>;
	/** After the last file: gives back the reserved room that is not used. */
	seal(): void;
	/** Safe while it is being read: that read fails, and the space is free when it has ended. */
	close(): Promise<void>;
}

let reserved = 0;
let loggedUnwritable = false;

/** Null when `maxBytes`, which the caller must not exceed, does not fit under the cap. */
export async function openSpool(maxBytes: number): Promise<Spool | null> {
	if (reserved + maxBytes > SPOOL_MAX_BYTES) return null;
	reserved += maxBytes;
	let room = maxBytes;
	const keepRoom = (bytes: number) => {
		reserved -= room - bytes;
		room = bytes;
	};

	const file = await openNameless().catch((cause: unknown) => {
		if (!loggedUnwritable) {
			warn('no temporary file can be written, so archives are held in memory', cause);
			loggedUnwritable = true;
		}
		return null;
	});
	if (!file) keepRoom(0);

	let written = 0;
	let inMemory = !file;

	return {
		get inMemory() {
			return inMemory;
		},
		async add(bytes) {
			const entry = { size: bytes.byteLength, crc32: crc32(bytes) };
			if (file && !inMemory) {
				const start = written;
				try {
					await writeAt(file, bytes, start);
					written += bytes.byteLength;
					return { ...entry, open: fromDisk(file, start, entry.size) };
				} catch (cause) {
					warn('a temporary file could not be written, so an archive is held in memory', cause);
					inMemory = true;
					await file.truncate(start).catch(() => {});
				}
			}
			return { ...entry, open: fromMemory(bytes) };
		},
		seal: () => keepRoom(written),
		async close() {
			await file?.close().catch(() => {});
			keepRoom(0);
		}
	};
}

/** Without a name the system frees it when it is closed or the process ends, a crash included. */
async function openNameless(): Promise<FileHandle> {
	const directory = await mkdtemp(join(tmpdir(), 'trust-center-'));
	let file: FileHandle | undefined;
	try {
		file = await open(join(directory, 'archive'), 'wx+', 0o600);
	} finally {
		await rm(directory, { recursive: true, force: true }).catch(async (cause: unknown) => {
			await file?.close();
			throw cause;
		});
	}
	return file;
}

async function writeAt(file: FileHandle, bytes: Uint8Array, start: number): Promise<void> {
	let done = 0;
	while (done < bytes.byteLength) {
		const left = bytes.byteLength - done;
		done += (await file.write(bytes, done, left, start + done)).bytesWritten;
	}
}

// Made outside `add`: a closure in there would keep the bytes of a file that is on disk.
const fromDisk = (file: FileHandle, start: number, size: number) => async () =>
	readRange(file, start, size);
const fromMemory = (bytes: Uint8Array) => async () => pieces(bytes);

async function* readRange(
	file: FileHandle,
	start: number,
	size: number
): AsyncGenerator<Uint8Array> {
	for (let done = 0; done < size;) {
		const chunk = Buffer.allocUnsafe(Math.min(SEND_CHUNK_BYTES, size - done));
		const { bytesRead } = await file.read(chunk, 0, chunk.byteLength, start + done);
		if (bytesRead === 0) return;
		done += bytesRead;
		yield chunk.subarray(0, bytesRead);
	}
}

function warn(message: string, cause: unknown): void {
	console.error(
		JSON.stringify({ level: 'warn', scope: 'delivery', message, error: faultFields(cause).message })
	);
}
