import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { Root, RootContent } from 'mdast';

export const SUBSET_NODE_TYPES = [
	'root',
	'heading',
	'paragraph',
	'text',
	'strong',
	'emphasis',
	'break',
	'list',
	'listItem',
	'thematicBreak'
] as const;

export type SubsetNodeType = (typeof SUBSET_NODE_TYPES)[number];

const ALLOWED = new Set<string>(SUBSET_NODE_TYPES);

export class MarkdownNotInSubset extends Error {
	readonly nodeType: string;

	constructor(nodeType: string) {
		super(`Markdown node type not permitted in an agreement body: ${nodeType}`);
		this.name = 'MarkdownNotInSubset';
		this.nodeType = nodeType;
	}
}

const processor = unified().use(remarkParse);

function assertSubset(node: { type: string }): void {
	if (!ALLOWED.has(node.type)) throw new MarkdownNotInSubset(node.type);

	const children = (node as { children?: RootContent[] }).children;
	if (!Array.isArray(children)) return;
	for (const child of children) assertSubset(child);
}

export function parseAgreementBody(markdown: string): Root {
	const root = processor.parse(markdown) as Root;
	assertSubset(root);
	return root;
}

export function isInSubset(markdown: string): boolean {
	try {
		parseAgreementBody(markdown);
		return true;
	} catch (cause) {
		if (cause instanceof MarkdownNotInSubset) return false;
		throw cause;
	}
}
