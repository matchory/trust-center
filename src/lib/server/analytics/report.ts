import type { GrantDisplayState } from '../../nda-types';
import { PDFDocument } from 'pdf-lib';
import { parseAgreementBody } from '../../markdown/subset';
import { grantState } from '../access/grant-state';
import { embedFaces } from '../pdf/fonts';
import { layoutAgreement } from '../pdf/layout';
import type { CompanyDetail } from './index';

function formatAt(date: Date): string {
	return `${date.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

const LINE_BREAK = /\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/g;
const ASCII_PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g;

/**
 * For every value a person chose: `assertSubset` throws on a link, backtick or HTML, so one
 * unescaped name would make the report impossible to generate.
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

type GrantDisplayStates = ReadonlyMap<string, GrantDisplayState>;

function grantWording(
	grant: CompanyDetail['grants'][number],
	generatedAt: Date,
	displayStates: GrantDisplayStates
): string {
	// Not worded as an agreement outstanding: here the wait is not the requester's.
	const shown = displayStates.get(grant.id);
	if (shown === 'ready' || shown === 'undeliverable' || (shown === 'blocked' && !grant.expiresAt)) {
		return 'not yet in force — it confers no access until its term starts';
	}

	switch (grantState(grant, generatedAt)) {
		case 'revoked':
			return `revoked ${formatAt(grant.revokedAt!)}`;
		case 'expired':
			return `expired ${formatAt(grant.expiresAt!)}`;
		case 'active':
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
