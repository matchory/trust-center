// Reads a PDF on stdin, writes its first page as WebP on stdout. A process of its own: a hostile
// file can hold a thread, exhaust memory or crash native code, and only a process can be killed.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const WIDTH = 480;
const MAX_HEIGHT = 960;
/** A4 at 600 dpi. */
const MAX_IMAGE_PIXELS = 40_000_000;

try {
	// Short of memory, the kernel then ends this process and not the server.
	writeFileSync('/proc/self/oom_score_adj', '1000');
} catch {
	// Not Linux.
}

const pdfjs = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
/** @param {string} folder */
const asset = (folder) => `${join(pdfjs, folder)}/`;

const pdf = await getDocument({
	data: new Uint8Array(await buffer(process.stdin)),
	maxImageSize: MAX_IMAGE_PIXELS,
	useSystemFonts: false,
	standardFontDataUrl: asset('standard_fonts'),
	cMapUrl: asset('cmaps'),
	wasmUrl: asset('wasm'),
	verbosity: 0
}).promise;
const page = await pdf.getPage(1);
const viewport = page.getViewport({ scale: WIDTH / page.getViewport({ scale: 1 }).width });
const canvas = createCanvas(WIDTH, Math.max(1, Math.min(MAX_HEIGHT, Math.round(viewport.height))));
await page.render({ canvas: /** @type {any} */ (canvas), viewport }).promise;
process.stdout.write(canvas.toBuffer('image/webp', 80), () => process.exit(0));
