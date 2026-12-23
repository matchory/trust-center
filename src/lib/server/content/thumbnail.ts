import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const THUMBNAIL_TYPE = 'image/webp';
export const THUMBNAIL_WIDTH = 480;
const MAX_HEIGHT = 960;
const RENDER_MS = 5_000;

let assets: string | undefined;

function asset(folder: string): string {
	assets ??= dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
	return `${join(assets, folder)}/`;
}

/** The first page as an image, or null for a file that cannot be drawn in time. */
export async function renderPdfThumbnail(bytes: Uint8Array): Promise<Uint8Array | null> {
	// A copy: pdfjs takes the buffer it is given.
	const task = getDocument({
		data: bytes.slice(),
		useSystemFonts: false,
		standardFontDataUrl: asset('standard_fonts'),
		cMapUrl: asset('cmaps'),
		wasmUrl: asset('wasm'),
		verbosity: 0
	});
	try {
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
		await task.destroy();
	}
}
