const SEND_CHUNK_BYTES = 64 * 1024;

/** What a 1 Mbit/s line needs, plus half a minute. */
export function sendDeadlineMs(byteLength: number): number {
	return 30_000 + (byteLength / 125_000) * 1000;
}

/** Holds the slot until read, cancelled or timed out: a stalled client keeps the bytes in memory. */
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
		// Nothing is queued ahead of the reader, so "closed" means "read".
		{ highWaterMark: 0 }
	);
}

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
