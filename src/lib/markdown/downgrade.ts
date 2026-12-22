import type {
	Root,
	RootContent,
	PhrasingContent,
	Table,
	TableRow,
	TableCell,
	ListItem
} from 'mdast';
import { SUBSET_NODE_TYPES } from './subset';

const ALLOWED = new Set<string>(SUBSET_NODE_TYPES);

/** mdast types a cell's children as phrasing, but a cell converted from DOCX can hold blocks. */
const BLOCK_IN_CELL = new Set<string>([
	'paragraph',
	'heading',
	'blockquote',
	'list',
	'thematicBreak',
	'code',
	'table'
]);

export interface Downgraded {
	root: Root;
	dropped: string[];
}

export function downgradeToSubset(root: Root): Downgraded {
	const dropped = new Set<string>();
	const children = rewriteBlock(root.children, dropped);

	return {
		root: { type: 'root', children },
		dropped: [...dropped].sort()
	};
}

/** Two functions, so a block never lands inside phrasing content, which is invalid mdast. */
function rewriteBlock(nodes: RootContent[], dropped: Set<string>): RootContent[] {
	return nodes.flatMap((node): RootContent[] => {
		if (ALLOWED.has(node.type)) {
			switch (node.type) {
				case 'heading':
					return [{ ...node, children: rewritePhrasing(node.children, dropped) }];

				case 'paragraph':
					return [{ ...node, children: rewritePhrasing(node.children, dropped) }];

				case 'list':
					return [
						{ ...node, children: node.children.map((item) => rewriteListItem(item, dropped)) }
					];

				default:
					return [node];
			}
		}

		dropped.add(node.type);

		switch (node.type) {
			case 'blockquote':
				return rewriteBlock(node.children, dropped);

			case 'code':
				return [{ type: 'paragraph', children: [{ type: 'text', value: node.value }] }];

			case 'table':
				return rewriteTable(node, dropped);

			default:
				return [];
		}
	});
}

function rewritePhrasing(nodes: PhrasingContent[], dropped: Set<string>): PhrasingContent[] {
	return nodes.flatMap((node): PhrasingContent[] => {
		if (ALLOWED.has(node.type)) {
			switch (node.type) {
				case 'strong':
					return [{ ...node, children: rewritePhrasing(node.children, dropped) }];

				case 'emphasis':
					return [{ ...node, children: rewritePhrasing(node.children, dropped) }];

				default:
					return [node];
			}
		}

		dropped.add(node.type);

		switch (node.type) {
			case 'link':
			case 'linkReference':
				return rewritePhrasing(node.children, dropped);

			case 'delete':
				return rewritePhrasing(node.children, dropped);

			case 'inlineCode':
				return [{ type: 'text', value: node.value }];

			default:
				return [];
		}
	});
}

function rewriteListItem(item: ListItem, dropped: Set<string>): ListItem {
	const children = rewriteBlock(item.children, dropped) as ListItem['children'];
	return { ...item, children };
}

function rewriteTable(table: Table, dropped: Set<string>): RootContent[] {
	return table.children.flatMap((row) => rewriteTableRow(row, dropped));
}

function rewriteTableRow(row: TableRow, dropped: Set<string>): RootContent[] {
	dropped.add('tableRow');

	const cells = row.children
		.flatMap((cell) => rewriteTableCell(cell, dropped))
		.map((node) => textOfNode(node))
		.filter((text) => text.length > 0);

	if (cells.length === 0) return [];
	return [{ type: 'paragraph', children: [{ type: 'text', value: cells.join(' — ') }] }];
}

function rewriteTableCell(
	cell: TableCell,
	dropped: Set<string>
): (RootContent | PhrasingContent)[] {
	dropped.add('tableCell');
	if (!cell.children) return [];

	return (cell.children as RootContent[]).flatMap((child) =>
		BLOCK_IN_CELL.has(child.type)
			? rewriteBlock([child], dropped)
			: rewritePhrasing([child as PhrasingContent], dropped)
	);
}

function textOfNode(node: RootContent | PhrasingContent): string {
	if ('value' in node && typeof node.value === 'string') return node.value;
	if (!('children' in node)) return '';

	const children = node.children as (RootContent | PhrasingContent)[];
	return children.map((child) => textOfNode(child)).join('');
}
