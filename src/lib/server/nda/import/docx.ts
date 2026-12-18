import mammoth from 'mammoth';
import rehypeParse from 'rehype-parse';
import rehypeRemark from 'rehype-remark';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
import type { Root } from 'mdast';
import { downgradeToSubset } from '../../../markdown/downgrade';
import { UploadRejected } from '../../upload';
import { inflateWithinBounds, ZipRefused, ZipTooLarge } from '../../zip-bounds';

const toMdast = unified().use(rehypeParse, { fragment: true }).use(rehypeRemark);
const serializer = unified().use(remarkStringify, { bullet: '-', rule: '-' });

/**
 * What an agreement may unpack to before mammoth is handed it. mammoth reads
 * every part whole and builds a node per element and attribute, so its cost
 * follows the markup, not the bytes: measured, 10 MB of short paragraphs (a
 * 32 KB upload) took 1.4 GB, and 22 MB of paragraphs carrying many attributes
 * 813 MB, while a real document of about 80,000 `<` and `=` took 137 MB. The
 * markup bound is two and a half times that document (the densest shape
 * measured at it peaked under 300 MB); the byte bound leaves room for the
 * images a contract carries (inflated, a picture is about its own size), which
 * hold almost no markup.
 */
const DOCX_BOUNDS = { maxEntries: 1000, maxBytes: 20 * 1024 * 1024, maxMarkup: 200_000 };

/**
 * DOCX → semantic HTML → mdast → the subset → Markdown.
 *
 * The middle two steps are the unified family `remark-parse` already belongs
 * to, rather than a string-based converter such as turndown: §13 chose a shared
 * AST so the validator, the renderer, the PDF layout and the editor agree
 * rather than approximately agree, and that argument covers the import path too
 * (P3.23).
 *
 * `dropped` names what the downgrade removed, so the author is told at the
 * moment they can still fix it — a real contract carries links and tables, and
 * refusing the document for containing one would make this useless on exactly
 * the input it exists for.
 */
export async function docxToMarkdown(
	bytes: Uint8Array
): Promise<{ markdown: string; dropped: string[] }> {
	try {
		await inflateWithinBounds(bytes, DOCX_BOUNDS);
	} catch (cause) {
		if (cause instanceof ZipRefused)
			throw new UploadRejected('This file could not be read as a DOCX.');
		if (cause instanceof ZipTooLarge) {
			throw new UploadRejected('This DOCX is too large once unpacked to import.');
		}
		throw cause;
	}

	const { value: html } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) });

	const parsed = toMdast.runSync(toMdast.parse(html)) as Root;
	const { root, dropped } = downgradeToSubset(parsed);

	return { markdown: serializer.stringify(root), dropped };
}
