import { describe, expect, it } from 'vitest';
import { reportBody } from '../../src/lib/server/analytics/report';
import type { CompanyDetail } from '../../src/lib/server/analytics';
import type { Root, RootContent } from 'mdast';

// Typed as the contract `reportBody` consumes, not as whatever this literal
// infers: `expiresAt: null` inferred as `null` made `withGrant` unable to vary
// the one field half these cases are about.
const detail: CompanyDetail = {
	domain: 'acme.example',
	requesters: [
		{ id: 'r1', name: 'A Person', email: 'a@acme.example', firstSeenAt: new Date('2026-01-02') }
	],
	// A null `expires_at` is not open-ended access: it is a grant waiting on an
	// acceptance, and the schema's CHECK guarantees the deadline that separates
	// `pending_acceptance` from `unaccepted`. This is the shape the product's
	// headline flow produces, so it is the base fixture.
	grants: [
		{
			id: 'g1',
			grantedAt: new Date('2026-01-03'),
			expiresAt: null,
			acceptanceDueAt: new Date('2026-02-10'),
			revokedAt: null,
			// All three scope sets populated in the base fixture, because
			// `access.ts` is explicit that none implies another: a fixture carrying
			// only one would let a renderer that drops the other two pass.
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

/** The fixture rendered. Every case below renders at the same instant against
 *  the same base URL; spelling all three arguments out per case buried which
 *  argument a case was actually varying. */
const render = (input = detail) => reportBody(input, GENERATED_AT, BASE_URL);

/** The base fixture with one grant field varied. Each grant-state case differs
 *  from the headline flow in one or two fields, and writing the whole five-field
 *  object out per case hid exactly that. */
const withGrant = (fields: Partial<CompanyDetail['grants'][number]>): CompanyDetail => ({
	...detail,
	grants: [{ ...detail.grants[0]!, ...fields }]
});

/** Collects every `text` node's value, in document order — what a reader sees. */
function flatten(node: Root | RootContent, out: string[]): string[] {
	if (node.type === 'text') out.push(node.value);
	if ('children' in node) for (const child of node.children) flatten(child, out);
	return out;
}

/**
 * The report as a reader receives it: parsed, then flattened to its text.
 * Every value nobody on our side chose goes through `escapeInline`, so a slug
 * or a name containing a Markdown-significant character — a hyphen is enough —
 * is spelled with backslashes in the source and read back as itself. A case
 * about what the document *says* has to assert here, not on the source.
 */
async function readerText(input = detail): Promise<string> {
	const { parseAgreementBody } = await import('../../src/lib/markdown/subset');
	return flatten(parseAgreementBody(render(input)), []).join('');
}

describe('reportBody', () => {
	// The parsed text: in the source, `acme.example` is escaped to `acme\.example`.
	it('names the company, the people, who took what and who they were', async () => {
		const body = await readerText();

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

	// Covers both directions: an erasure exercised *before* this report is
	// generated is exactly why a name can be missing from it, so "later" (past
	// tense only) would have invited the wrong belief — recast in the perfect,
	// covering before and after alike.
	it('does not imply erasure only ever happens after the report is read', () => {
		const body = render();

		expect(body).toContain('whether before or after this report was generated');
	});

	// The first sentence must enumerate what the report covers rather than claim
	// "all activity". It used to enumerate the two things the report did *not*
	// carry; both now ship, so the disclaimer has to be gone — a scope statement
	// that under-claims is as wrong as one that over-claims, and this is the
	// assertion that would have caught the sentence being left behind.
	it('enumerates what it covers, and no longer disclaims what it now carries', () => {
		const body = render();

		expect(body).not.toMatch(/covers all activity/i);
		expect(body).toContain('the agreement acceptances attributed to them');
		expect(body).toContain('the access grants issued to them and what each one covers');
		expect(body).not.toMatch(/does not include agreement acceptances/i);
		expect(body).not.toMatch(/scope of what was granted/i);
	});

	/**
	 * The no-count assertion has to fail on a real regression, not merely on the
	 * word "erased"/"purged" appearing near a digit — this project's own
	 * disclosure sentence never uses either word, so a regex keyed on them can
	 * never fail. This checks the actual sentence, and that it carries no digit
	 * anywhere in the paragraph that makes the disclosure.
	 */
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

	// `remark-gfm` is deliberately not installed, so a pipe table parses to a
	// harmless `paragraph`/`text` node — the parse test above would not notice
	// one leaking into the source. This is the assertion that actually stands in
	// for "no table": the generator must never emit pipe-table syntax at all.
	it('never emits pipe-table syntax', () => {
		const body = render();
		expect(body).not.toMatch(/^\s*\|.*\|\s*$/m);
	});

	// A grant that has already lapsed must read as lapsed, not as live — an
	// auditor scanning the list for "still active" has only this document.
	it('marks a lapsed grant as expired rather than merely stating its date', () => {
		const body = render(withGrant({ expiresAt: new Date('2026-01-20'), acceptanceDueAt: null }));
		expect(body).toContain('expired 2026-01-20');
	});

	it('marks a not-yet-lapsed grant as still expiring, not expired', () => {
		const body = render(withGrant({ expiresAt: new Date('2026-03-01'), acceptanceDueAt: null }));
		expect(body).toContain('expires 2026-03-01');
		expect(body).not.toContain('expired 2026-03-01');
	});

	/**
	 * The defect this document could do the most damage with. A grant with no
	 * `expires_at` is *inert* — `grantState()` and the schema's own CHECK both say
	 * it is waiting on an acceptance and confers access to nothing — and the
	 * report rendered it as "no expiry set", which an auditor reads as
	 * open-ended access. Every agreement-gated grant sits in this state until it
	 * is accepted, so this was the headline flow.
	 */
	it('says an unaccepted grant confers no access, never that it has no expiry', () => {
		const body = render();

		expect(body).not.toContain('no expiry set');
		expect(body).toContain('not yet in force');
		expect(body).toContain('confers no access until the agreement is accepted');
		expect(body).toContain('due by 2026-02-10');
	});

	// Past its deadline the grant is not merely waiting — it never came into
	// force, and it never will. The two must not read the same.
	it('distinguishes a grant past its acceptance deadline from one still awaiting it', () => {
		const body = render(withGrant({ acceptanceDueAt: new Date('2026-01-10') }));
		expect(body).toContain('never came into force');
		expect(body).toContain('was not accepted by 2026-01-10');
		expect(body).not.toContain('not yet in force');
	});

	// Revocation wins over every other state, which is `grantState()`'s
	// documented priority order and not this module's own opinion.
	it('reports a revoked grant as revoked even though it has no expiry', () => {
		const body = render(withGrant({ revokedAt: new Date('2026-01-15') }));
		expect(body).toContain('revoked 2026-01-15');
		expect(body).not.toContain('not yet in force');
	});

	// A document deleted after it was downloaded is named by its id, and the
	// report has to say so — otherwise the reader takes `deleted document <uuid>`
	// for a slug, and the only stated reason a download can look odd is erasure,
	// which is the wrong cause.
	it('discloses that a since-deleted document is named by its identifier', () => {
		const body = render();

		expect(body).toContain('has since been deleted from this trust centre is still listed');
		expect(body).toContain("named by that document's internal identifier");
	});

	// Design §4: "each access grant, with its scope". All three sets are named
	// separately because none implies another — a grant carrying a tier and a
	// group confers both, and a renderer that showed only one would describe the
	// grant as narrower than it is.
	// Asserted on the parsed text rather than the Markdown source: a slug goes
	// through `escapeInline`, so `soc2-bundle` is spelled `soc2\-bundle` in the
	// source and read back as itself. What the report promises is what the
	// reader sees.
	it('states all three parts of a grant’s scope', async () => {
		const text = await readerText();

		expect(text).toContain('tier request');
		expect(text).toContain('group soc2-bundle');
		expect(text).toContain('2 individually named documents');
	});

	// A grant with no scope row at all is representable, and an empty clause
	// after "Scope:" reads as a rendering fault rather than as a fact.
	it('says so plainly when a grant records no scope', () => {
		const body = render(withGrant({ tiers: [], groupSlugs: [], documentCount: 0 }));

		expect(body).toContain('Scope: no scope recorded.');
	});

	// Design §4: "each agreement acceptance, with the template, the version, and
	// the template SHA-256". The hash is the half that makes the line evidence —
	// it names the exact bytes agreed to — so it is asserted in full rather than
	// by a prefix that a truncation would still satisfy.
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

	// The erasure paragraph covers downloads, and had to grow to cover
	// acceptances too: `purge.ts` leaves `nda_acceptance`'s identity columns
	// standing under the Art. 17(3)(e) exemption, so an erased person's
	// acceptance exists and is deliberately not listed. A reader who counts
	// acceptances against agreements they know were signed must be told why the
	// numbers differ, for the same reason §4.1 requires it of downloads.
	it('discloses that an erased person’s acceptance is retained but unlisted', () => {
		const body = render();

		expect(body).toContain("an erased person's acceptance record is retained");
		expect(body).toContain('it is not listed here and is not counted here');
	});

	// `typed_name` is free text the signatory themselves supplied, so it carries
	// the same hazard as a requester's name one case below — and it reaches the
	// report through a different field, which is exactly how the escaping gets
	// forgotten for one of them.
	it('escapes a hostile typed name on an acceptance', async () => {
		const { parseAgreementBody } = await import('../../src/lib/markdown/subset');
		const hostileName = 'A `Signer` <x> [y](z)';

		const root = parseAgreementBody(
			render({ ...detail, acceptances: [{ ...detail.acceptances[0]!, typedName: hostileName }] })
		);

		expect(flatten(root, []).join('')).toContain(hostileName);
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
					documentId: 'd1',
					at: new Date('2026-01-04'),
					version: 2,
					requesterId: 'r1',
					requesterName: hostileName
				}
			]
		};

		// Parsed once and asserted on: a `not.toThrow()` before this line only
		// repeated what reaching `flatten` below already proves.
		const root = parseAgreementBody(render(hostile));
		const text = flatten(root, []).join('');
		expect(text).toContain(hostileName);
	});
});
