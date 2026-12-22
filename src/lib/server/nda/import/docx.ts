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

/** mammoth builds a node per element and attribute, so memory follows the markup, not the bytes. */
const DOCX_BOUNDS = { maxEntries: 1000, maxBytes: 20 * 1024 * 1024, maxMarkup: 200_000 };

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
