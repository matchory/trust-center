const SEND_CHUNK_BYTES = 64 * 1024;

/** What a 1 Mbit/s line needs, plus half a minute. */
export function sendDeadlineMs(byteLength: number): number {
	return 30_000 + (byteLength / 125_000) * 1000;
}

function* pieces(bytes: Uint8Array): Generator<Uint8Array> {
	for (let at = 0; at < bytes.byteLength; at += SEND_CHUNK_BYTES) {
		yield bytes.subarray(at, at + SEND_CHUNK_BYTES);
	}
}

/** Holds the slot until read, cancelled or timed out: a stalled client keeps the bytes in memory. */
export function heldBody(
	bytes: Uint8Array,
	release: () => void = () => {},
	deadlineMs?: number
): ReadableStream<Uint8Array> {
	return timedBody(pieces(bytes), bytes.byteLength, release, deadlineMs);
}

/** Calls `release` once: when the last piece is read, the reader gives up or the time is over. */
export function timedBody(
	chunks: Iterator<Uint8Array> | AsyncIterator<Uint8Array>,
	byteLength: number,
	release: () => void = () => {},
	deadlineMs: number = sendDeadlineMs(byteLength)
): ReadableStream<Uint8Array> {
	let source: typeof chunks | null = chunks;
	let deadline: ReturnType<typeof setTimeout>;
	const finish = () => {
		if (!source) return;
		clearTimeout(deadline);
		// Closes a file the source was still reading. It may be in the middle of a read.
		void Promise.resolve(source.return?.()).catch(() => {});
		source = null;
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
			async pull(controller) {
				try {
					const next = await source?.next();
					if (!source || !next) return;
					if (!next.done) return controller.enqueue(next.value);
				} catch (cause) {
					finish();
					throw cause;
				}
				finish();
				controller.close();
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
