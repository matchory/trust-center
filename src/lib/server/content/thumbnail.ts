import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { getDocument, PDFWorker } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { assertPdfInflationWithinBounds } from '../pdf/inflation';

export const THUMBNAIL_TYPE = 'image/webp';
export const THUMBNAIL_WIDTH = 480;
const MAX_HEIGHT = 960;
const RENDER_MS = 5_000;
/** A4 at 600 dpi. An image is decoded in one step that nothing can stop. */
const MAX_IMAGE_PIXELS = 40_000_000;

let assets: string | undefined;

function asset(folder: string): string {
	assets ??= dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
	return `${join(assets, folder)}/`;
}

/** The first page as an image, or null for a file that cannot be drawn in time or within bounds. */
export async function renderPdfThumbnail(
	bytes: Uint8Array,
	maxInflatedBytes: number
): Promise<Uint8Array | null> {
	// pdfjs's own loopback answers in microtasks: it reads a whole page before the event loop turns,
	// and before the deadline is looked at. Over a channel every message is a turn.
	const { port1, port2 } = new MessageChannel();
	let task: ReturnType<typeof getDocument> | undefined;
	try {
		await assertPdfInflationWithinBounds(bytes, maxInflatedBytes, 'draws');
		// As a string: pdfjs ships no types for its worker build.
		const reader: { WorkerMessageHandler: { initializeFromPort(port: MessagePort): void } } =
			await import('pdfjs-dist/legacy/build/pdf.worker.mjs' as string);
		reader.WorkerMessageHandler.initializeFromPort(port1);
		// A copy: pdfjs takes the buffer it is given.
		task = getDocument({
			data: bytes.slice(),
			worker: new PDFWorker({ port: port2 as never, verbosity: 0 }),
			maxImageSize: MAX_IMAGE_PIXELS,
			useSystemFonts: false,
			standardFontDataUrl: asset('standard_fonts'),
			cMapUrl: asset('cmaps'),
			wasmUrl: asset('wasm'),
			verbosity: 0
		});
		// Loaded here: a platform without the native build loses thumbnails, not the server.
		const { createCanvas } = await import('@napi-rs/canvas');
		const pdf = await task.promise;
		const page = await pdf.getPage(1);
		const natural = page.getViewport({ scale: 1 });
		if (!(natural.width > 0) || !(natural.height > 0)) return null;

		const viewport = page.getViewport({ scale: THUMBNAIL_WIDTH / natural.width });
		const canvas = createCanvas(
			THUMBNAIL_WIDTH,
			Math.max(1, Math.min(MAX_HEIGHT, Math.round(viewport.height)))
		);
		const render = page.render({
			canvas: canvas as unknown as HTMLCanvasElement,
			viewport
		});
		// pdfjs draws in slices and, under Node, continues in a microtask: without this a slow page
		// holds the event loop until it is done, and nothing could stop it.
		const deadline = Date.now() + RENDER_MS;
		render.onContinue = (proceed: () => void) => {
			if (Date.now() > deadline) render.cancel();
			else setImmediate(proceed);
		};
		await render.promise;
		return new Uint8Array(canvas.toBuffer(THUMBNAIL_TYPE, 80));
	} catch {
		return null;
	} finally {
		await task?.destroy().catch(() => {});
		port1.close();
		port2.close();
	}
}
