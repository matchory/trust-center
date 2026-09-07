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
 */
function escapeInline(text: string): string {
	return text.replace(/[\\`*_[\]<>!#-]/g, (char) => `\\${char}`);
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
function grantWording(grant: CompanyDetail['grants'][number], generatedAt: Date): string {
	// Each `!` below restates what the branch already guarantees: `grantState`
	// returns `revoked` only for a revoked row, and `expired`/`active` only for
	// one with an expiry.
	switch (grantState(grant, generatedAt)) {
		case 'revoked':
			return `revoked ${formatAt(grant.revokedAt!)}`;
		case 'expired':
			return `expired ${formatAt(grant.expiresAt!)}`;
		case 'active':
			return `expires ${formatAt(grant.expiresAt!)}`;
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

function grantList(detail: CompanyDetail, generatedAt: Date): string {
	if (detail.grants.length === 0) return 'No access grant has been issued to this domain.';
	return detail.grants
		.map((g) => `- Granted ${formatAt(g.grantedAt)} — ${grantWording(g, generatedAt)}`)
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
export function reportBody(detail: CompanyDetail, generatedAt: Date, baseUrl: string): string {
	const domain = escapeInline(detail.domain);

	return `Access report for **${domain}**, generated ${formatAt(generatedAt)} via ${baseUrl}.

## Scope of this report

This report lists, for **${domain}** as recorded up to the generation timestamp above: the requesters known at this domain, the access grants issued to them, and the document downloads attributed to them. It does not include agreement acceptances (which template, which version, and their hash) or the scope of what was granted (tiers, groups, term length) — those are tracked separately and are not part of this report. A download of a document that has since been deleted from this trust centre is still listed: it is named by that document's internal identifier, because its title no longer exists to be looked up.

Anyone who has exercised their right to erasure, whether before or after this report was generated, does not appear above: their company affiliation is cleared, so they no longer show up among this domain's requesters, and separately the person recorded against their past downloads is cleared too. Those download events are not deleted — they remain in this trust centre's audit log, no longer linked to any person. As a result, the list of downloads below is not the complete history of downloads ever made for this domain: some downloads in this trust centre's own log belong to no name here. This report gives no count of such requesters, because that count would itself be information about people who asked to be forgotten.

## Requesters

${requesterList(detail)}

## Access grants

${grantList(detail, generatedAt)}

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
		parseAgreementBody(reportBody(input.detail, input.generatedAt, input.baseUrl)),
		faces,
		{
			title,
			lead: `Prepared by ${input.organization}`
		}
	);

	pdf.setTitle(title);
	return pdf.save();
}
