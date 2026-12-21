/**
 * Per-process bounds on what delivery holds in memory: a pool of slots, and a
 * response body that keeps its slot until the bytes have been read. Shared by
 * the archives (`bundle.ts`) and the watermarked single download (`serve.ts`).
 */

/**
 * How much of a body one read hands over. Small beside the file, so what sits
 * in the socket's buffer for a client that has stopped reading is this and not
 * the file.
 */
const SEND_CHUNK_BYTES = 64 * 1024;

/**
 * How long a response may hold its slot: what a 1 Mbit/s line needs for these
 * bytes, plus half a minute. About 28 minutes at `BUNDLE_MAX_BYTES`, under a
 * minute and a half for 5 MB. By size rather than one figure for the ceiling,
 * because the public pack has a single slot and every held minute is one in
 * which other visitors are told to try again.
 */
export function sendDeadlineMs(byteLength: number): number {
	return 30_000 + (byteLength / 125_000) * 1000;
}

/**
 * Bytes in memory as a response body that keeps `release`'s slot until they
 * are out of memory's way: `release` runs once, when the last piece has been
 * handed to the reader, when the reader cancels (adapter-node does when the
 * connection closes), or when `deadlineMs` passes. Pieces are produced only as
 * they are read, so a stalled client stalls the stream rather than filling a
 * buffer.
 *
 * Past the deadline the stream fails and lets go of the bytes themselves, not
 * only of the slot: a connection that stays open without reading would
 * otherwise keep the bytes for as long as it liked.
 */
export function heldBody(
	bytes: Uint8Array,
	release: () => void,
	deadlineMs: number = sendDeadlineMs(bytes.byteLength)
): ReadableStream<Uint8Array> {
	let rest: Uint8Array | null = bytes;
	let deadline: ReturnType<typeof setTimeout>;
	const finish = () => {
		clearTimeout(deadline);
		rest = null;
		release();
	};

	return new ReadableStream<Uint8Array>(
		{
			start(controller) {
				deadline = setTimeout(() => {
					finish();
					controller.error(new Error('The response was not read in time.'));
				}, deadlineMs);
				// A pending download must not keep a stopping process alive.
				deadline.unref();
			},
			pull(controller) {
				if (!rest) return;
				controller.enqueue(rest.subarray(0, SEND_CHUNK_BYTES));
				rest = rest.subarray(SEND_CHUNK_BYTES);
				if (rest.byteLength === 0) {
					controller.close();
					finish();
				}
			},
			cancel: finish
		},
		// Nothing queued ahead of the reader: the last piece is produced when it
		// is asked for, which is what makes "closed" mean "read".
		{ highWaterMark: 0 }
	);
}

/** A per-process counter of slots; each claim's release is idempotent. */
export function slotPool(size: number): () => (() => void) | null {
	let building = 0;
	return () => {
		if (building >= size) return null;
		building += 1;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			building -= 1;
		};
	};
}
