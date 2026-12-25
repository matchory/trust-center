import { execFile } from 'node:child_process';
import { resolve } from 'node:path';

export const THUMBNAIL_TYPE = 'image/webp';
const DRAW_MS = 5_000;

let previous: Promise<unknown> = Promise.resolve();

/**
 * The first page as an image, or null for a file that cannot be drawn in time. Only for a file that
 * `checkPdfUpload` found drawable: pdfjs inflates without a limit.
 */
export function renderPdfThumbnail(bytes: Uint8Array): Promise<Uint8Array | null> {
	const deadline = AbortSignal.timeout(DRAW_MS);
	// One at a time: a drawing may take a gigabyte before its deadline.
	const drawn = previous.then(() => draw(bytes, deadline)).catch(() => null);
	previous = drawn;
	return drawn;
}

function draw(bytes: Uint8Array, deadline: AbortSignal): Promise<Uint8Array | null> {
	if (deadline.aborted) return Promise.resolve(null);
	return new Promise((done) => {
		const child = execFile(
			process.execPath,
			[resolve('tools/draw-thumbnail.js')],
			// No environment: the process that reads an untrusted file is given none of the secrets.
			{ encoding: 'buffer', env: {}, signal: deadline, killSignal: 'SIGKILL' },
			(failed, image) => done(failed ? null : new Uint8Array(image))
		);
		// It may end before it has read everything.
		child.stdin!.on('error', () => {});
		child.stdin!.end(bytes);
	});
}
