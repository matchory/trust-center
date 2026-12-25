import { describe, expect, it } from 'vitest';
import { renderReport, reportBody } from '../../src/lib/server/analytics/report';
import { drawnText } from '../helpers/pdf';
import type { CompanyDetail } from '../../src/lib/server/analytics';
import type { Root, RootContent } from 'mdast';

const detail: CompanyDetail = {
	domain: 'acme.example',
	requesters: [
		{ id: 'r1', name: 'A Person', email: 'a@acme.example', firstSeenAt: new Date('2026-01-02') }
	],
	grants: [
		{
			id: 'g1',
			grantedAt: new Date('2026-01-03'),
			expiresAt: null,
			acceptanceDueAt: new Date('2026-02-10'),
			revokedAt: null,
			tiers: ['request'],
			groupSlugs: ['soc2-bundle'],
			documentCount: 2
		}
	],
	acceptances: [
		{
			id: 'a1',
			acceptedAt: new Date('2026-01-03'),
			typedName: 'A Person',
			templateSlug: 'mutual-nda',
			version: 3,
			templateSha256: 'a'.repeat(64)
		}
	],
	downloads: [
		{
			slug: 'soc2',
			documentId: 'd1',
			at: new Date('2026-01-04'),
			version: 2,
			requesterId: 'r1',
			requesterName: 'A Person'
		}
	]
};

const GENERATED_AT = new Date('2026-02-01');
const BASE_URL = 'https://trust.example.com';

const render = (input = detail) => reportBody(input, GENERATED_AT, BASE_URL);

const withGrant = (fields: Partial<CompanyDetail['grants'][number]>): CompanyDetail => ({
	...detail,
	grants: [{ ...detail.grants[0]!, ...fields }]
});

function flatten(node: Root | RootContent, out: string[]): string[] {
	if (node.type === 'text') out.push(node.value);
	if ('children' in node) for (const child of node.children) flatten(child, out);
	return out;
}

/** As a reader receives it: in the source, `escapeInline` spells even a hyphen with a backslash. */
async function readerText(input = detail): Promise<string> {
	const { parseAgreementBody } = await import('../../src/lib/markdown/subset');
	return flatten(parseAgreementBody(render(input)), []).join('');
}

describe('reportBody', () => {
	it('names the company, the people, who took what and who they were', async () => {
		const body = await readerText();

		expect(body).toContain('acme.example');
		expect(body).toContain('a@acme.example');
		expect(body).toContain('soc2');
		expect(body).toContain('A Person');
	});

	it('names no agreement for a grant that waits on something else', () => {
		const body = reportBody(detail, GENERATED_AT, BASE_URL, new Map([['g1', 'undeliverable']]));
		expect(body).toContain('not yet in force — it confers no access until its term starts');
		expect(body).not.toContain('due by');
	});

	it('says a running grant gives no access while everything in it is blocked', () => {
		const running = withGrant({ expiresAt: new Date('2026-03-01'), acceptanceDueAt: null });
		const body = reportBody(running, GENERATED_AT, BASE_URL, new Map([['g1', 'blocked']]));
		expect(body).toContain('but conferring no access at the time of this report');
	});

	it('states that erasure removes attribution without removing the event', () => {
		const body = render();

		expect(body.toLowerCase()).toContain('erasure');
		expect(body).toContain('https://trust.example.com');
		expect(body).toContain('2026-02-01');
	});

	it('does not imply erasure only ever happens after the report is read', () => {
		const body = render();

		expect(body).toContain('whether before or after this report was generated');
	});

	it('enumerates what it covers, and no longer disclaims what it now carries', () => {
		const body = render();

		expect(body).not.toMatch(/covers all activity/i);
		expect(body).toContain('the agreement acceptances attributed to them');
		expect(body).toContain('the access grants issued to them and what each one covers');
		expect(body).not.toMatch(/does not include agreement acceptances/i);
		expect(body).not.toMatch(/scope of what was granted/i);
	});

	/** The disclosure never says "erased" or "purged", so a regex on those words could not fail. */
	it('gives no number for erased requesters', () => {
		const body = render();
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

		expect(() => parseAgreementBody(render())).not.toThrow();
	});

	// `remark-gfm` is not installed, so a pipe table parses as harmless text and only the source
	// shows it.
	it('never emits pipe-table syntax', () => {
		const body = render();
		expect(body).not.toMatch(/^\s*\|.*\|\s*$/m);
	});

	it('marks a lapsed grant as expired rather than merely stating its date', () => {
		const body = render(withGrant({ expiresAt: new Date('2026-01-20'), acceptanceDueAt: null }));
		expect(body).toContain('expired 2026-01-20');
	});

	it('marks a not-yet-lapsed grant as still expiring, not expired', () => {
		const body = render(withGrant({ expiresAt: new Date('2026-03-01'), acceptanceDueAt: null }));
		expect(body).toContain('expires 2026-03-01');
		expect(body).not.toContain('expired 2026-03-01');
	});

	it('says an unaccepted grant confers no access, never that it has no expiry', () => {
		const body = render();

		expect(body).not.toContain('no expiry set');
		expect(body).toContain('not yet in force');
		expect(body).toContain('confers no access until the agreement is accepted');
		expect(body).toContain('due by 2026-02-10');
	});

	it('distinguishes a grant past its acceptance deadline from one still awaiting it', () => {
		const body = render(withGrant({ acceptanceDueAt: new Date('2026-01-10') }));
		expect(body).toContain('never came into force');
		expect(body).toContain('was not accepted by 2026-01-10');
		expect(body).not.toContain('not yet in force');
	});

	it('reports a revoked grant as revoked even though it has no expiry', () => {
		const body = render(withGrant({ revokedAt: new Date('2026-01-15') }));
		expect(body).toContain('revoked 2026-01-15');
		expect(body).not.toContain('not yet in force');
	});

	it('discloses that a since-deleted document is named by its identifier', () => {
		const body = render();

		expect(body).toContain('has since been deleted from this trust centre is still listed');
		expect(body).toContain("named by that document's internal identifier");
	});

	it('states all three parts of a grant’s scope', async () => {
		const text = await readerText();

		expect(text).toContain('tier request');
		expect(text).toContain('group soc2-bundle');
		expect(text).toContain('2 individually named documents');
	});

	it('says so plainly when a grant records no scope', () => {
		const body = render(withGrant({ tiers: [], groupSlugs: [], documentCount: 0 }));

		expect(body).toContain('Scope: no scope recorded.');
	});

	it('names the template, the version and the full template hash', async () => {
		const text = await readerText();

		expect(text).toContain('mutual-nda');
		expect(text).toContain('version 3');
		expect(text).toContain('A Person');
		expect(text).toContain('a'.repeat(64));
	});

	it('says an acceptance list is empty rather than omitting the section', () => {
		const body = render({ ...detail, acceptances: [] });

		expect(body).toContain('## Agreement acceptances');
		expect(body).toContain('No agreement acceptance is currently attributed to this domain.');
	});

	it('discloses that an erased person’s acceptance is retained but unlisted', () => {
		const body = render();

		expect(body).toContain("an erased person's acceptance record is retained");
		expect(body).toContain('it is not listed here and is not counted here');
	});

	it('escapes a hostile typed name on an acceptance', async () => {
		const { parseAgreementBody } = await import('../../src/lib/markdown/subset');
		const hostileName = 'A `Signer` <x> [y](z)';

		const root = parseAgreementBody(
			render({ ...detail, acceptances: [{ ...detail.acceptances[0]!, typedName: hostileName }] })
		);

		expect(flatten(root, []).join('')).toContain(hostileName);
	});

	/**
	 * The subset parser throws on a backtick, a link or raw HTML, so an unescaped name would block
	 * the whole report.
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
					documentId: 'd1',
					at: new Date('2026-01-04'),
					version: 2,
					requesterId: 'r1',
					requesterName: hostileName
				}
			]
		};

		const root = parseAgreementBody(render(hostile));
		const text = flatten(root, []).join('');
		expect(text).toContain(hostileName);
	});
});

describe('renderReport', () => {
	it('draws the report as a PDF', async () => {
		const drawn = await drawnText(
			await renderReport({
				detail,
				organization: 'Example Trust GmbH',
				generatedAt: new Date('2026-02-01T00:00:00Z'),
				baseUrl: 'https://trust.example.com',
				fontDir: './assets/fonts',
				displayStates: new Map()
			})
		);

		expect(drawn).toContain('Access report: acme.example');
		expect(drawn).toContain('Prepared by Example Trust GmbH');
		expect(drawn).toContain('a@acme.example');
	});
});
