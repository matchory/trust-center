import {
	degrees,
	PDFArray,
	PDFDocument,
	PDFHexString,
	PDFName,
	PDFRawStream,
	PDFRef,
	PDFFlateStream,
	rgb,
	type PDFPage
} from 'pdf-lib';
import { embedFace } from '../pdf/fonts';
import { decodeWithinBounds, loadPdfWithinBounds } from '../pdf/inflation';
import { coverageOf, degradeToCoverage, fitSize } from '../pdf/text';
import { withSpan } from '../telemetry';
import type { Span } from '@opentelemetry/api';

export interface WatermarkRecipient {
	name: string;
	company: string;
	email: string;
	at: Date;
	notice: string;
}

/** A row stored before the form had this bound is clipped. */
export const STAMP_FIELD_MAX = 200;

export async function stampPdf(
	source: Uint8Array | PDFDocument,
	fontDir: string,
	recipient: WatermarkRecipient,
	deliveryId: string,
	maxInflatedBytes: number
): Promise<Uint8Array> {
	return withSpan('document watermark', {}, (span) =>
		stamp(source, fontDir, recipient, deliveryId, maxInflatedBytes, span)
	);
}

/** The recipient never reaches the span: erasure cannot reach telemetry. */
async function stamp(
	source: Uint8Array | PDFDocument,
	fontDir: string,
	recipient: WatermarkRecipient,
	deliveryId: string,
	maxInflatedBytes: number,
	span: Span
): Promise<Uint8Array> {
	const pdf =
		source instanceof PDFDocument ? source : await loadPdfWithinBounds(source, maxInflatedBytes);
	// Loading decodes no page content, so merging has a bound of its own.
	const budget = { left: maxInflatedBytes };
	span.setAttribute('document.pages', pdf.getPageCount());
	const font = await embedFace(pdf, fontDir, 'regular');
	const coverage = coverageOf(font);

	const timestamp = `${recipient.at.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
	const identity = attribution(recipient, coverage);
	const company = recipient.company.slice(0, STAMP_FIELD_MAX);
	const line = `${identity} · ${company} · ${recipient.email} · ${timestamp}`;

	const footer = degradeToCoverage(line, coverage);
	// The verified address: name and company are whatever the requester typed.
	const band = degradeToCoverage(recipient.email, coverage);
	const notice = degradeToCoverage(recipient.notice, coverage);

	const replaced = new Set<PDFRef>();
	for (const page of pdf.getPages()) {
		const { width, height } = page.getSize();

		// Across the middle, so cropping the margins does not remove it.
		page.drawText(band, {
			x: width * 0.12,
			y: height * 0.42,
			size: fitSize(font, band, 42, width * 0.88),
			font,
			color: rgb(0.6, 0.6, 0.6),
			opacity: 0.18,
			rotate: degrees(30)
		});

		page.drawText(footer, {
			x: 28,
			y: 22,
			size: fitSize(font, footer, 7, width - 56),
			font,
			color: rgb(0.25, 0.25, 0.25),
			opacity: 0.85
		});

		page.drawText(notice, {
			x: 28,
			y: 12,
			size: fitSize(font, notice, 7, width - 56),
			font,
			color: rgb(0.25, 0.25, 0.25),
			opacity: 0.85
		});

		for (const ref of mergeContents(page, deliveryId, budget)) replaced.add(ref);
	}
	// After every page, because two pages may share a content stream.
	for (const ref of replaced) pdf.context.delete(ref);

	// In the trailer too, where it outlives the visible stamp; `document.downloaded` records the same id.
	const id = PDFHexString.of(deliveryId);
	pdf.context.trailerInfo.ID = pdf.context.obj([id, id]);

	return pdf.save();
}

/** One merged stream, so the stamp cannot be dropped alone. Delete the unstamped originals. */
function mergeContents(page: PDFPage, deliveryId: string, budget: { left: number }): PDFRef[] {
	const { node, doc } = page;
	const contents = node.Contents();
	const refs =
		contents instanceof PDFArray ? contents.asArray() : [node.get(PDFName.of('Contents'))];

	const parts: Uint8Array[] = [new TextEncoder().encode(`% ${deliveryId}\n`)];
	for (const ref of refs) {
		const stream = doc.context.lookup(ref);
		if (stream instanceof PDFRawStream) {
			const decoded = decodeWithinBounds(stream, budget.left);
			budget.left -= decoded.byteLength;
			parts.push(decoded);
		} else if (stream instanceof PDFFlateStream) parts.push(stream.getUnencodedContents());
		else throw new Error('A page content entry is not a stream.');
		// Content streams are split only at token boundaries, so a newline between them is safe.
		parts.push(new Uint8Array([0x0a]));
	}

	node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(concat(parts))));
	return refs.filter((ref) => ref instanceof PDFRef);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

function attribution(recipient: WatermarkRecipient, coverage: ReadonlySet<number>): string {
	const name = degradeToCoverage(recipient.name.slice(0, STAMP_FIELD_MAX), coverage).trim();
	if (name.length > 0) return name;

	return recipient.email.split('@')[0]!;
}
