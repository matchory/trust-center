import type { Root, RootContent } from 'mdast';
import { describe, expect, it } from 'vitest';
import type { CompanyDetail } from '../../src/lib/server/analytics';
import { reportBody } from '../../src/lib/server/analytics/report';
import { parseAgreementBody } from '../../src/lib/markdown/subset';

/** A company whose requesters are named as given; the other sections are empty. */
function company(names: string[]): CompanyDetail {
	return {
		domain: 'acme.example',
		requesters: names.map((name, index) => ({
			id: `r${index}`,
			name,
			email: `person${index}@acme.example`,
			firstSeenAt: new Date('2026-01-02')
		})),
		grants: [],
		acceptances: [],
		downloads: []
	};
}

const render = (names: string[]) =>
	reportBody(company(names), new Date('2026-02-01'), 'https://trust.example.com');

function text(node: Root | RootContent): string {
	if (node.type === 'text') return node.value;
	return 'children' in node ? node.children.map(text).join('') : '';
}

/** The list items of the section under the heading `title`, as the reader sees them. */
function itemsUnder(root: Root, title: string): string[] {
	const start = root.children.findIndex((node) => node.type === 'heading' && text(node) === title);
	const items: string[] = [];
	for (const node of root.children.slice(start + 1)) {
		if (node.type === 'heading') break;
		if (node.type === 'list') items.push(...node.children.map(text));
	}
	return items;
}

describe('the company access report', () => {
	it('keeps a requester-chosen name inside that requester’s own entry, whatever it contains', () => {
		// A name is the requester's to choose, line breaks included.
		const forged = parseAgreementBody(
			render(['Eve Example\n\n+ Mallory Fake accepted mutual-nda on 2026-01-01', 'A Person'])
		);
		const items = itemsUnder(forged, 'Requesters');
		expect.soft(items, 'one entry per requester').toHaveLength(2);
		expect.soft(items[0]).toContain('Mallory Fake');

		// A fence opened by a name must not take the report out of the subset.
		const fenced = render(['Eve Example\n~~~\ncode\n~~~']);
		expect.soft(() => parseAgreementBody(fenced)).not.toThrow();
	});

	// The finding's wider list: markers and underlines that would start a block
	// on a line of their own, and an entity the parser would otherwise decode.
	// Each is read back as typed, line breaks as spaces.
	it.each(['1. y', '2) y', 'x\n===', 'x\n---', 'x | y', '&amp; y', '+ y', '~~~'])(
		'reads %j back as the text it was, in one entry',
		(name) => {
			const root = parseAgreementBody(render([name, 'A Person']));
			const items = itemsUnder(root, 'Requesters');
			expect(items).toHaveLength(2);
			expect(items[0]).toContain(name.replace(/\n/g, ' '));
		}
	);
});
