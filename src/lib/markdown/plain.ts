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
 * A Markdown body as plain text, one block per line: what the search shows of an
 * update around a match. Parsed rather than stripped, for the reasons below.
 */
export function plainText(markdown: string): string {
	return blocks(processor.parse(markdown))
		.map((block) => block.replace(/\s+/g, ' ').trim())
		.filter(Boolean)
		.join('\n');
}

const segmenters = new Map<string, Intl.Segmenter>();

/**
 * One segmenter per locale and granularity, built on first use: constructing
 * one loads the locale's break rules, and the home page and search ask for the
 * same few on every request. The key set is bounded by the compiled locales.
 */
export function segmenter(locale: string, granularity: 'grapheme' | 'sentence'): Intl.Segmenter {
	const key = `${locale}:${granularity}`;
	let found = segmenters.get(key);
	if (!found) {
		found = new Intl.Segmenter(locale, { granularity });
		segmenters.set(key, found);
	}
	return found;
}

/**
 * The first sentence of a Markdown body as plain text, cut at a word boundary
 * past `max` characters (graphemes): the one-line preview of an update on the home page.
 *
 * Parsed rather than stripped with a pattern, so emphasis markers and raw HTML
 * never reach the page as literal text, and the result is only ever rendered
 * as text. Headings are skipped: in a preview they read as a stray fragment
 * run into the sentence after them. Sentence boundaries are the locale's
 * (`Intl.Segmenter`), and a line break between blocks always ends one.
 */
export function firstSentence(markdown: string, locale: string, max = 140): string {
	const text = plainText(markdown);

	const [first] = segmenter(locale, 'sentence').segment(text);
	const sentence = (first?.segment ?? '').trim();

	// Counted and cut in graphemes, not UTF-16 units: a unit cut can leave half
	// a surrogate pair (a stray replacement character on the page), and a code
	// point cut can still split a flag or a family emoji.
	const characters = Array.from(
		segmenter(locale, 'grapheme').segment(sentence),
		(part) => part.segment
	);
	if (characters.length <= max) return sentence;

	// Slicing the joined string at a space is safe: a space is a grapheme of its own.
	const cut = characters.slice(0, max + 1).join('');
	const boundary = cut.lastIndexOf(' ');
	const kept = boundary > 0 ? cut.slice(0, boundary) : characters.slice(0, max).join('');
	return `${kept.replace(/[\s,;:]+$/, '')}…`;
}
