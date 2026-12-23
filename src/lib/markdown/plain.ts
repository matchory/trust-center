import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { Nodes } from 'mdast';

const processor = unified().use(remarkParse);

function words(node: Nodes): string {
	if (node.type === 'text' || node.type === 'inlineCode') return node.value;
	if (node.type === 'html') return '';
	if (node.type === 'break') return ' ';
	return 'children' in node ? node.children.map((child) => words(child as Nodes)).join('') : '';
}

function blocks(node: Nodes): string[] {
	if (node.type === 'heading') return [];
	if (node.type === 'paragraph') return [words(node)];
	return 'children' in node ? node.children.flatMap((child) => blocks(child as Nodes)) : [];
}

export function plainText(markdown: string): string {
	return blocks(processor.parse(markdown))
		.map((block) => block.replace(/\s+/g, ' ').trim())
		.filter(Boolean)
		.join('\n');
}

const segmenters = new Map<string, Intl.Segmenter>();

/** Cached: constructing a segmenter loads the locale's break rules. */
export function segmenter(locale: string, granularity: 'grapheme' | 'sentence'): Intl.Segmenter {
	const key = `${locale}:${granularity}`;
	let found = segmenters.get(key);
	if (!found) {
		found = new Intl.Segmenter(locale, { granularity });
		segmenters.set(key, found);
	}
	return found;
}

export function firstSentence(markdown: string, locale: string, max = 140): string {
	const text = plainText(markdown);

	const [first] = segmenter(locale, 'sentence').segment(text);
	const sentence = (first?.segment ?? '').trim();

	// Graphemes: a cut by code unit or code point can split an emoji.
	const characters = Array.from(
		segmenter(locale, 'grapheme').segment(sentence),
		(part) => part.segment
	);
	if (characters.length <= max) return sentence;

	const cut = characters.slice(0, max + 1).join('');
	const boundary = cut.lastIndexOf(' ');
	const kept = boundary > 0 ? cut.slice(0, boundary) : characters.slice(0, max).join('');
	return `${kept.replace(/[\s,;:]+$/, '')}…`;
}
