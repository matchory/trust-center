import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
import type { Root, RootContent } from 'mdast';
// The only build that runs under Node: the others need `DOMMatrix` on import.
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export class PdfHasNoText extends Error {
	constructor() {
		super('This PDF contains no extractable text — it is probably a scan.');
		this.name = 'PdfHasNoText';
	}
}

const LINE_TOLERANCE_PT = 2;
const PARAGRAPH_GAP_RATIO = 1.8;
const HEADING_SIZE_RATIO = 1.15;
const TITLE_SIZE_RATIO = 1.5;

interface Line {
	text: string;
	size: number;
	gapBelow: number;
}

const serializer = unified().use(remarkStringify, { bullet: '-', rule: '-' });

export async function pdfToMarkdown(bytes: Uint8Array): Promise<string> {
	const lines = await extractLines(bytes);
	if (lines.length === 0) throw new PdfHasNoText();

	const body = bodySize(lines);
	const children: RootContent[] = [];
	let paragraph: string[] = [];

	const flush = (): void => {
		if (paragraph.length === 0) return;
		children.push({ type: 'paragraph', children: [{ type: 'text', value: paragraph.join(' ') }] });
		paragraph = [];
	};

	for (const line of lines) {
		if (line.size >= body * HEADING_SIZE_RATIO) {
			flush();
			children.push({
				type: 'heading',
				depth: line.size >= body * TITLE_SIZE_RATIO ? 1 : 2,
				children: [{ type: 'text', value: line.text }]
			});
			continue;
		}

		paragraph.push(line.text);
		if (line.gapBelow > line.size * PARAGRAPH_GAP_RATIO) flush();
	}

	flush();

	const root: Root = { type: 'root', children };

	// The serializer escapes a leading `1. `, so an enumerated clause does not become an ordered list.
	return serializer.stringify(root);
}

interface PositionedItem {
	str: string;
	transform: number[];
	height: number;
}

async function extractLines(bytes: Uint8Array): Promise<Line[]> {
	// Keep the task: in pdfjs-dist 6 only it can tear the worker down.
	const task = getDocument({ data: bytes, useSystemFonts: false });

	const lines: Line[] = [];

	try {
		const pdf = await task.promise;
		for (let number = 1; number <= pdf.numPages; number++) {
			const page = await pdf.getPage(number);
			const content = await page.getTextContent();
			lines.push(...groupIntoLines(content.items as PositionedItem[]));
		}
	} finally {
		await task.destroy();
	}

	return lines;
}

function groupIntoLines(items: readonly PositionedItem[]): Line[] {
	const drawn = items.filter((item) => item.str.trim().length > 0);
	if (drawn.length === 0) return [];

	const sorted = [...drawn].sort((left, right) => {
		const dy = right.transform[5]! - left.transform[5]!;
		return Math.abs(dy) > LINE_TOLERANCE_PT ? dy : left.transform[4]! - right.transform[4]!;
	});

	const grouped: { y: number; size: number; parts: string[] }[] = [];

	for (const item of sorted) {
		const y = item.transform[5]!;
		const last = grouped.at(-1);

		if (last && Math.abs(last.y - y) <= LINE_TOLERANCE_PT) {
			last.parts.push(item.str);
			last.size = Math.max(last.size, item.height);
			continue;
		}

		grouped.push({ y, size: item.height, parts: [item.str] });
	}

	return grouped.map((line, index) => ({
		text: line.parts.join('').replace(/\s+/g, ' ').trim(),
		size: line.size,
		gapBelow: grouped[index + 1] ? line.y - grouped[index + 1]!.y : Number.POSITIVE_INFINITY
	}));
}

function bodySize(lines: readonly Line[]): number {
	const counts = new Map<number, number>();
	for (const line of lines) {
		const size = Math.round(line.size * 2) / 2;
		counts.set(size, (counts.get(size) ?? 0) + 1);
	}

	let best = 0;
	let seen = -1;
	for (const [size, count] of counts) {
		// A tie goes to the smaller size, or a short document takes its heading for the body.
		if (count > seen || (count === seen && size < best)) {
			best = size;
			seen = count;
		}
	}

	return best;
}
