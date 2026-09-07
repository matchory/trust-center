import { PDFDocument } from 'pdf-lib';
import { parseAgreementBody } from '../../markdown/subset';
import { embedFaces } from '../pdf/fonts';
import { layoutAgreement } from '../pdf/layout';
import type { CompanyDetail } from './index';

function formatAt(date: Date): string {
	// UTC, spelled out, same as the NDA record: a report read in another
	// timezone years later must not be ambiguous about when something happened.
	return `${date.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

function requesterList(detail: CompanyDetail): string {
	if (detail.requesters.length === 0) {
		return 'No requester is currently attributed to this domain.';
	}
	return detail.requesters
		.map((r) => `- **${r.name}** (${r.email}) — first seen ${formatAt(r.firstSeenAt)}`)
		.join('\n');
}

function grantList(detail: CompanyDetail): string {
	if (detail.grants.length === 0) return 'No access grant has been issued to this domain.';
	return detail.grants
		.map((g) => {
			const status = g.revokedAt
				? `revoked ${formatAt(g.revokedAt)}`
				: g.expiresAt
					? `expires ${formatAt(g.expiresAt)}`
					: 'no expiry set';
			return `- Granted ${formatAt(g.grantedAt)} — ${status}`;
		})
		.join('\n');
}

function downloadList(detail: CompanyDetail): string {
	if (detail.downloads.length === 0) return 'No download is currently attributed to this domain.';
	return detail.downloads
		.map((d) => `- **${d.slug}**${d.version !== null ? ` v${d.version}` : ''} — ${formatAt(d.at)}`)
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
	return `Access report for **${detail.domain}**, generated ${formatAt(generatedAt)} via ${baseUrl}.

## Scope of this report

This report covers all activity recorded for **${detail.domain}** up to the generation timestamp above. When a requester for this domain later exercises their right to erasure, their company affiliation is cleared and they no longer appear among the requesters listed here; separately, the actor recorded against their past downloads is cleared too. Those download events are not deleted — they remain in the deployment's own records, now attributed to nobody. Because of this, the per-person download figures below do not sum to any deployment-wide total: some downloads recorded elsewhere in the deployment belong to no name in this report. This report gives no count of such requesters, because that count would itself be information about people who asked to be forgotten.

## Requesters

${requesterList(detail)}

## Access grants

${grantList(detail)}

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
