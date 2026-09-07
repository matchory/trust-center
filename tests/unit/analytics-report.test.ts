import { describe, expect, it } from 'vitest';
import { reportBody } from '../../src/lib/server/analytics/report';
import type { Root, RootContent } from 'mdast';

const detail = {
	domain: 'acme.example',
	requesters: [
		{ id: 'r1', name: 'A Person', email: 'a@acme.example', firstSeenAt: new Date('2026-01-02') }
	],
	grants: [{ id: 'g1', grantedAt: new Date('2026-01-03'), expiresAt: null, revokedAt: null }],
	downloads: [
		{
			slug: 'soc2',
			at: new Date('2026-01-04'),
			version: 2,
			requesterId: 'r1',
			requesterName: 'A Person'
		}
	]
};

/** Collects every `text` node's value, in document order — what a reader sees. */
function flatten(node: Root | RootContent, out: string[]): string[] {
	if (node.type === 'text') out.push(node.value);
	if ('children' in node) for (const child of node.children) flatten(child, out);
	return out;
}

describe('reportBody', () => {
	it('names the company, the people, who took what and who they were', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');

		expect(body).toContain('acme.example');
		expect(body).toContain('a@acme.example');
		expect(body).toContain('soc2');
		// Fix round 1: the report's whole purpose is naming who took what, so the
		// download itself must carry the person, not sit next to an unjoined list.
		expect(body).toContain('A Person');
	});

	/**
	 * Spec §4.1. Without this sentence a recipient counts rows, finds the
	 * per-person figures do not sum to the total, and concludes the record is
	 * unreliable — when it is behaving exactly as designed.
	 */
	it('states that erasure removes attribution without removing the event', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');

		expect(body.toLowerCase()).toContain('erasure');
		expect(body).toContain('https://trust.example.com');
		expect(body).toContain('2026-02-01');
	});

	// Covers both directions: an erasure exercised *before* this report is
	// generated is exactly why a name can be missing from it, so "later" (past
	// tense only) would have invited the wrong belief — recast in the perfect,
	// covering before and after alike.
	it('does not imply erasure only ever happens after the report is read', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');

		expect(body).toContain('whether before or after this report was generated');
	});

	// The first sentence must enumerate what the report covers and say plainly
	// what it excludes, rather than claim "all activity" — agreement acceptances
	// and grant scope are real activity this report does not carry (ruled as
	// follow-up work, spec §4).
	it('enumerates what it covers and says plainly what it excludes', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');

		expect(body).not.toMatch(/covers all activity/i);
		expect(body).toContain('agreement acceptances');
		expect(body).toContain('scope of what was granted');
	});

	/**
	 * The no-count assertion has to fail on a real regression, not merely on the
	 * word "erased"/"purged" appearing near a digit — this project's own
	 * disclosure sentence never uses either word, so a regex keyed on them can
	 * never fail. This checks the actual sentence, and that it carries no digit
	 * anywhere in the paragraph that makes the disclosure.
	 */
	it('gives no number for erased requesters', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');
		const sentence =
			'This report gives no count of such requesters, because that count would itself be ' +
			'information about people who asked to be forgotten.';

		expect(body).toContain(sentence);

		const start = body.indexOf('Anyone who has exercised their right to erasure');
		expect(start).toBeGreaterThanOrEqual(0);
		const end = body.indexOf(sentence) + sentence.length;
		expect(body.slice(start, end)).not.toMatch(/\d/);
	});

	it('parses as the Markdown subset the PDF engine accepts', async () => {
		const { parseAgreementBody } = await import('../../src/lib/markdown/subset');

		expect(() =>
			parseAgreementBody(reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com'))
		).not.toThrow();
	});

	// `remark-gfm` is deliberately not installed, so a pipe table parses to a
	// harmless `paragraph`/`text` node — the parse test above would not notice
	// one leaking into the source. This is the assertion that actually stands in
	// for "no table": the generator must never emit pipe-table syntax at all.
	it('never emits pipe-table syntax', () => {
		const body = reportBody(detail, new Date('2026-02-01'), 'https://trust.example.com');
		expect(body).not.toMatch(/^\s*\|.*\|\s*$/m);
	});

	// A grant that has already lapsed must read as lapsed, not as live — an
	// auditor scanning the list for "still active" has only this document.
	it('marks a lapsed grant as expired rather than merely stating its date', () => {
		const lapsed = {
			...detail,
			grants: [
				{
					id: 'g1',
					grantedAt: new Date('2026-01-03'),
					expiresAt: new Date('2026-01-20'),
					revokedAt: null
				}
			]
		};

		const body = reportBody(lapsed, new Date('2026-02-01'), 'https://trust.example.com');
		expect(body).toContain('expired 2026-01-20');
	});

	it('marks a not-yet-lapsed grant as still expiring, not expired', () => {
		const active = {
			...detail,
			grants: [
				{
					id: 'g1',
					grantedAt: new Date('2026-01-03'),
					expiresAt: new Date('2026-03-01'),
					revokedAt: null
				}
			]
		};

		const body = reportBody(active, new Date('2026-02-01'), 'https://trust.example.com');
		expect(body).toContain('expires 2026-03-01');
		expect(body).not.toContain('expired 2026-03-01');
	});

	/**
	 * Spec §4.1's critical fix: `report.ts:18` used to interpolate a requester's
	 * own name straight into Markdown that is then parsed. `assertSubset` raises
	 * on any node type outside the subset rather than downgrading it, and a
	 * backtick, a link, an autolink, an image or raw HTML each produce one — so
	 * an unescaped hostile name made the *whole report* impossible to generate,
	 * for exactly the person the report is evidence about.
	 */
	it('escapes a hostile requester name so the report can still be generated, readably', async () => {
		const { parseAgreementBody } = await import('../../src/lib/markdown/subset');
		const hostileName = 'A `Person` <x> [y](z)';
		const hostile = {
			...detail,
			requesters: [
				{
					id: 'r1',
					name: hostileName,
					email: 'a@acme.example',
					firstSeenAt: new Date('2026-01-02')
				}
			],
			downloads: [
				{
					slug: 'soc2',
					at: new Date('2026-01-04'),
					version: 2,
					requesterId: 'r1',
					requesterName: hostileName
				}
			]
		};

		const body = reportBody(hostile, new Date('2026-02-01'), 'https://trust.example.com');

		expect(() => parseAgreementBody(body)).not.toThrow();

		const root = parseAgreementBody(body);
		const text = flatten(root, []).join('');
		expect(text).toContain(hostileName);
	});
});
