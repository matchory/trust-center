import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { Nodes } from 'mdast';

const processor = unified().use(remarkParse);

/** The words a node renders, without its syntax. Raw HTML is not words. */
function words(node: Nodes): string {
	if (node.type === 'text' || node.type === 'inlineCode') return node.value;
	if (node.type === 'html') return '';
	if (node.type === 'break') return ' ';
	return 'children' in node ? node.children.map((child) => words(child as Nodes)).join('') : '';
}

/** Each block's words on a line of its own, so one paragraph never runs into the next. */
function blocks(node: Nodes): string[] {
	if (node.type === 'heading') return [];
	if (node.type === 'paragraph') return [words(node)];
	return 'children' in node ? node.children.flatMap((child) => blocks(child as Nodes)) : [];
}

/**
 * The first sentence of a Markdown body as plain text, cut at a word boundary
 * past `max` characters: the one-line preview of an update on the home page.
 *
 * Parsed rather than stripped with a pattern, so emphasis markers and raw HTML
 * never reach the page as literal text, and the result is only ever rendered
 * as text. Headings are skipped: in a preview they read as a stray fragment
 * run into the sentence after them. Sentence boundaries are the locale's
 * (`Intl.Segmenter`), and a line break between blocks always ends one.
 */
export function firstSentence(markdown: string, locale: string, max = 140): string {
	const text = blocks(processor.parse(markdown))
		.map((block) => block.replace(/\s+/g, ' ').trim())
		.filter(Boolean)
		.join('\n');

	const [first] = new Intl.Segmenter(locale, { granularity: 'sentence' }).segment(text);
	const sentence = (first?.segment ?? '').trim();
	if (sentence.length <= max) return sentence;

	const cut = sentence.slice(0, max + 1);
	const boundary = cut.lastIndexOf(' ');
	return `${(boundary > 0 ? cut.slice(0, boundary) : sentence.slice(0, max)).replace(/[\s,;:]+$/, '')}…`;
}
