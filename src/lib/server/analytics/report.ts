import type { GrantDisplayState } from '../../nda-types';
import { PDFDocument } from 'pdf-lib';
import { parseAgreementBody } from '../../markdown/subset';
import { grantState } from '../access/grants';
import { embedFaces } from '../pdf/fonts';
import { layoutAgreement } from '../pdf/layout';
import type { CompanyDetail } from './index';

function formatAt(date: Date): string {
	// UTC, spelled out, same as the NDA record: a report read in another
	// timezone years later must not be ambiguous about when something happened.
	return `${date.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

/** CommonMark's line endings, and the ones a renderer or a reader may also break on. */
const LINE_BREAK = /\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/g;
/** Every character CommonMark's backslash escape applies to (CommonMark §2.4). */
const ASCII_PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g;

/**
 * Backslash-escapes every Markdown-significant character in a value nobody on
 * our side chose — a requester's own name or address, a document slug, the
 * company domain. Applied to *every* such value, including the ones a validator
 * two modules away happens to keep safe today (Zod's `email`, `COMPANY_DOMAIN`
 * in `analytics/index.ts`): the property this report needs is "no field can
 * make the document ungenerable", and that must not depend on remembering which
 * fields are pre-validated.
 *
 * `reportBody`'s whole output goes through `parseAgreementBody`, unlike
 * `nda/record.ts`'s `closing.fields`, which sidestep this by never being
 * parsed at all. A name is not so lucky here: it sits inside list items
 * alongside prose, so it must survive parsing rather than avoid it. A
 * backtick, a link, an autolink, an image or raw HTML each produce a node
 * `SUBSET_NODE_TYPES` does not list, and `assertSubset` *raises* rather than
 * downgrading — so an unescaped hostile name does not render oddly, it makes
 * the report impossible to generate at all, for exactly the person the report
 * is evidence about. CommonMark backslash-escapes are consumed by the parser,
 * so the escaped character still reads normally in the rendered PDF.
 *
 * Line breaks become spaces first, since a value on a line of its own starts a block; then all
 * ASCII punctuation is escaped rather than a list of the characters known to matter.
 */
function escapeInline(text: string): string {
	return text.replace(LINE_BREAK, ' ').replace(ASCII_PUNCTUATION, (char) => `\\${char}`);
}

function requesterList(detail: CompanyDetail): string {
	if (detail.requesters.length === 0) {
		return 'No requester is currently attributed to this domain.';
	}
	return detail.requesters
		.map(
			(r) =>
				`- **${escapeInline(r.name)}** (${escapeInline(r.email)}) — ` +
				`first seen ${formatAt(r.firstSeenAt)}`
		)
		.join('\n');
}

/** `grantDisplayStates`' answer for the report's grants. */
type GrantDisplayStates = ReadonlyMap<string, GrantDisplayState>;

/**
 * What a grant's state means, in words, for a reader who has never seen this
 * product's enum.
 *
 * The state itself is *not* derived here: `grantState()` (`access/grants.ts`)
 * is this codebase's single source of truth, and its documented priority order
 * is what makes `expires_at IS NULL` mean exactly one thing — a grant waiting
 * on an acceptance, conferring access to nothing. This function used to derive
 * it a second time and rendered that case as "no expiry set", telling an
 * auditor an inert grant was open-ended access, in the one document that leaves
 * the building. Every agreement-gated grant sits in that state until it is
 * accepted, so it was the headline flow that read wrongest.
 */
function grantWording(
	grant: CompanyDetail['grants'][number],
	generatedAt: Date,
	displayStates: GrantDisplayStates
): string {
	// The agreement and its deadline only where the wait is the requester's: a
	// grant that is about to start, or that the operator has to act on, is not
	// one anybody failed to accept.
	const shown = displayStates.get(grant.id);
	if (shown === 'ready' || shown === 'undeliverable' || (shown === 'blocked' && !grant.expiresAt)) {
		return 'not yet in force — it confers no access until its term starts';
	}

	// Each `!` below restates what the branch already guarantees: `grantState`
	// returns `revoked` only for a revoked row, and `expired`/`active` only for
	// one with an expiry.
	switch (grantState(grant, generatedAt)) {
		case 'revoked':
			return `revoked ${formatAt(grant.revokedAt!)}`;
		case 'expired':
			return `expired ${formatAt(grant.expiresAt!)}`;
		case 'active':
			// As the console's badge says: a running grant none of whose documents can
			// be delivered is not one that gives access today.
			return shown === 'blocked'
				? `in force until ${formatAt(grant.expiresAt!)}, but conferring no access at the time of this report — a required agreement has no version that can be accepted`
				: `expires ${formatAt(grant.expiresAt!)}`;
		case 'pending_acceptance':
			return (
				'not yet in force — it confers no access until the agreement is accepted' +
				(grant.acceptanceDueAt ? `, due by ${formatAt(grant.acceptanceDueAt)}` : '')
			);
		case 'unaccepted':
			return (
				'never came into force — the agreement was not accepted' +
				(grant.acceptanceDueAt ? ` by ${formatAt(grant.acceptanceDueAt)}` : '') +
				', so no access was ever conferred'
			);
	}
}

/**
 * What the grant permitted, in words — design §4's "with its scope".
 *
 * The three sets are listed separately rather than merged into one phrase
 * because `access.ts` is explicit that "nothing implies anything else": a grant
 * naming a tier and a group confers both, and flattening them into a single
 * count would tell a reader the grant was narrower than it is.
 *
 * A grant with no set at all is possible in the schema, and saying so plainly
 * beats an empty clause that reads like a rendering bug.
 */
function grantScope(grant: CompanyDetail['grants'][number]): string {
	const parts: string[] = [];

	if (grant.tiers.length > 0) {
		parts.push(
			`${grant.tiers.length === 1 ? 'tier' : 'tiers'} ${grant.tiers.map((t) => `**${escapeInline(t)}**`).join(', ')}`
		);
	}
	if (grant.groupSlugs.length > 0) {
		parts.push(
			`${grant.groupSlugs.length === 1 ? 'group' : 'groups'} ` +
				grant.groupSlugs.map((slug) => `**${escapeInline(slug)}**`).join(', ')
		);
	}
	if (grant.documentCount > 0) {
		parts.push(
			`${grant.documentCount} individually named ${grant.documentCount === 1 ? 'document' : 'documents'}`
		);
	}

	return parts.length === 0 ? 'no scope recorded' : parts.join('; ');
}

function grantList(
	detail: CompanyDetail,
	generatedAt: Date,
	displayStates: GrantDisplayStates
): string {
	if (detail.grants.length === 0) return 'No access grant has been issued to this domain.';
	return detail.grants
		.map(
			(g) =>
				`- Granted ${formatAt(g.grantedAt)} — ${grantWording(g, generatedAt, displayStates)}. ` +
				`Scope: ${grantScope(g)}.`
		)
		.join('\n');
}

/**
 * Each acceptance with the three things design §4 asks for — template, version
 * and the template SHA-256 — plus the name the signatory typed, without which
 * a per-company report lists agreements belonging to nobody.
 *
 * The hash is what makes the line evidence rather than an assertion: it names
 * the exact bytes accepted, so a recipient holding the template can verify that
 * what they were shown is what this report says was agreed.
 */
function acceptanceList(detail: CompanyDetail): string {
	if (detail.acceptances.length === 0) {
		return 'No agreement acceptance is currently attributed to this domain.';
	}
	return detail.acceptances
		.map(
			(a) =>
				`- **${escapeInline(a.typedName)}** accepted **${escapeInline(a.templateSlug)}** ` +
				`version ${a.version} on ${formatAt(a.acceptedAt)} — ` +
				`template SHA-256 ${escapeInline(a.templateSha256)}`
		)
		.join('\n');
}

function downloadList(detail: CompanyDetail): string {
	if (detail.downloads.length === 0) return 'No download is currently attributed to this domain.';
	return detail.downloads
		.map((d) => {
			const version = d.version !== null ? ` v${d.version}` : '';
			return (
				`- **${escapeInline(d.requesterName)}** downloaded ` +
				`**${escapeInline(d.slug)}**${version} — ${formatAt(d.at)}`
			);
		})
		.join('\n');
}

/**
 * The Markdown body of the access report, in the subset `parseAgreementBody`
 * accepts — headings, paragraphs, lists, bold and italic, nothing more. No
 * table: the layout engine does not lay one out (spec §5.1).
 *
 * A pure function of the query result and the moment it is called, so it is
 * unit-testable with no database and no PDF engine.
 */
export function reportBody(
	detail: CompanyDetail,
	generatedAt: Date,
	baseUrl: string,
	displayStates: GrantDisplayStates = new Map()
): string {
	const domain = escapeInline(detail.domain);

	return `Access report for **${domain}**, generated ${formatAt(generatedAt)} via ${baseUrl}.

## Scope of this report

This report lists, for **${domain}** as recorded up to the generation timestamp above: the requesters known at this domain, the access grants issued to them and what each one covers, the agreement acceptances attributed to them, and the document downloads attributed to them. A download of a document that has since been deleted from this trust centre is still listed: it is named by that document's internal identifier, because its title no longer exists to be looked up. A grant's individually named documents are given as a count rather than by name, because a document removed from this trust centre also leaves the grants that named it.

Anyone who has exercised their right to erasure, whether before or after this report was generated, does not appear above: their company affiliation is cleared, so they no longer show up among this domain's requesters, and separately the person recorded against their past downloads is cleared too. Those download events are not deleted — they remain in this trust centre's audit log, no longer linked to any person. As a result, the list of downloads below is not the complete history of downloads ever made for this domain: some downloads in this trust centre's own log belong to no name here. The same applies to the agreement acceptances: an erased person's acceptance record is retained, because an agreement that cannot identify who entered into it is not worth keeping, but it is not listed here and is not counted here. This report gives no count of such requesters, because that count would itself be information about people who asked to be forgotten.

## Requesters

${requesterList(detail)}

## Access grants

${grantList(detail, generatedAt, displayStates)}

## Agreement acceptances

${acceptanceList(detail)}

## Downloads

${downloadList(detail)}
`;
}

export interface RenderReportInput {
	detail: CompanyDetail;
	organization: string;
	generatedAt: Date;
	baseUrl: string;
	fontDir: string;
	displayStates: GrantDisplayStates;
}

/**
 * The one artifact that leaves the building: a per-company access report an
 * operator hands to a customer or an auditor. Mirrors `nda/record.ts` — same
 * engine, same faces, so the two documents an operator ever hands out read as
 * one family.
 */
export async function renderReport(input: RenderReportInput): Promise<Uint8Array> {
	const pdf = await PDFDocument.create();
	const faces = await embedFaces(pdf, input.fontDir);
	const title = `Access report: ${input.detail.domain}`;

	layoutAgreement(
		pdf,
		parseAgreementBody(
			reportBody(input.detail, input.generatedAt, input.baseUrl, input.displayStates)
		),
		faces,
		{
			title,
			lead: `Prepared by ${input.organization}`
		}
	);

	pdf.setTitle(title);
	return pdf.save();
}
