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

/** A claim that names its holder is refused while that holder has a slot. */
export function slotPool(size: number) {
	const holders = new Set<string | symbol>();
	const claim = (holder: string | symbol = Symbol()): (() => void) | null => {
		if (holders.size >= size || holders.has(holder)) return null;
		holders.add(holder);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			holders.delete(holder);
		};
	};
	return Object.assign(claim, { holds: (holder: string) => holders.has(holder) });
}
