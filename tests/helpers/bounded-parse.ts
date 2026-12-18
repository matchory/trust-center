/**
 * Child-process entry for `boundedParse`, run by Node directly (type stripping), so only
 * erasable TypeScript here. Prints what happened as one JSON line.
 */
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';

// Source modules import siblings without an extension, which Node does not resolve.
registerHooks({
	resolve(specifier, context, nextResolve) {
		try {
			return nextResolve(specifier, context);
		} catch (cause) {
			const code = (cause as { code?: string }).code;
			if (specifier.startsWith('.') && code === 'ERR_MODULE_NOT_FOUND') {
				return nextResolve(`${specifier}.ts`, context);
			}
			throw cause;
		}
	}
});

const [kind, path] = process.argv.slice(2);
const src = (relative: string) => new URL(`../../src/lib/server/${relative}`, import.meta.url).href;

function report(result: { outcome: 'accepted' | 'refused'; name?: string; detail: string }) {
	process.stdout.write(`${JSON.stringify(result)}\n`);
}

const bytes = new Uint8Array(await readFile(path!));

try {
	if (kind === 'xlsx') {
		const { readSheetRows } = await import(src('answers/sheet.ts'));
		const rows = await readSheetRows(bytes, 'xlsx', {
			questionColumn: 'A',
			answerColumn: 'B',
			skipRows: 1,
			maxRows: 2000
		});
		report({ outcome: 'accepted', detail: `${rows.length} rows read` });
	} else if (kind === 'pdf') {
		const { readPdfPageCount } = await import(src('upload.ts'));
		const { pdfInflatedMax } = await import(src('pdf/inflation.ts'));
		const pages = await readPdfPageCount(bytes, 500, pdfInflatedMax(25 * 1024 * 1024));
		report({ outcome: 'accepted', detail: `page count ${pages}` });
	} else {
		throw new TypeError(`unknown kind ${kind}`);
	}
} catch (cause) {
	const error = cause as Error;
	report({ outcome: 'refused', name: error.constructor.name, detail: error.message });
}
