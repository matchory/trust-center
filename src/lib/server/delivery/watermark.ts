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
	/** Localized confidentiality notice, rendered in the requester's locale. */
	notice: string;
}

/**
 * The longest name or company the stamp draws. The request form refuses longer, and a row stored
 * before it did is clipped here rather than measured and drawn on every page of every download.
 */
export const STAMP_FIELD_MAX = 200;

/**
 * Loads, stamps every page, and re-saves. This is why gated delivery buffers
 * rather than streams (spec §6.5): pdf-lib holds the whole document in memory.
 * The bound is MAX_UPLOAD_MB, the same ceiling that admitted the file.
 *
 * The stamp is page content rather than document metadata, because metadata is
 * trivially stripped and invisible in most viewers — a watermark that does not
 * survive a casual re-save is not evidence of anything.
 */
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

/**
 * `recipient` — name, company, email — never reaches the span: telemetry is
 * outside the reach of the requester-erasure path, and none of it may end up
 * there (spec §8). The page count is all this span carries, and it is not known
 * until the document is loaded, so it is set here rather than passed in.
 */
async function stamp(
	source: Uint8Array | PDFDocument,
	fontDir: string,
	recipient: WatermarkRecipient,
	deliveryId: string,
	maxInflatedBytes: number,
	span: Span
): Promise<Uint8Array> {
	// `ignoreEncryption` is deliberately NOT set: a document we cannot fully
	// parse is one we cannot prove we stamped, and a silently unstamped gated
	// download is worse than a failed one.
	const pdf =
		source instanceof PDFDocument ? source : await loadPdfWithinBounds(source, maxInflatedBytes);
	// Merging decodes every page's content, which loading never did, so it has a bound of its own.
	const budget = { left: maxInflatedBytes };
	span.setAttribute('document.pages', pdf.getPageCount());
	// The same embedded typeface the record PDF draws with. A standard font is
	// WinAnsi-only, and the name it could not encode is exactly the one this
	// stamp exists to carry. One face, not four: the stamp draws in one, and
	// embedding the rest would cost every gated download for nothing.
	//
	// An embedded face is not full Unicode either — the bundled one stops at
	// Cyrillic, and `NDA_FONT_DIR` is the operator's answer for a script beyond
	// it. What follows is what happens when they have not set it: the stamp
	// degrades in the rendering rather than dropping characters (spec §6.4).
	const font = await embedFace(pdf, fontDir, 'regular');
	const coverage = coverageOf(font);

	const timestamp = `${recipient.at.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
	const identity = attribution(recipient, coverage);
	const company = recipient.company.slice(0, STAMP_FIELD_MAX);
	const line = `${identity} · ${company} · ${recipient.email} · ${timestamp}`;

	// Every line is degraded as a whole, separators included: `·` is Latin-1 and
	// the bundled face has it, but an operator who swapped the four files for a
	// CJK set may not, and a stamp that boxes its own punctuation is no better
	// than one that boxes a name. `degradeToCoverage` is idempotent, so `identity`
	// having been through it already costs nothing.
	const footer = degradeToCoverage(line, coverage);
	// The band names the verified address: name and company are whatever the requester typed.
	const band = degradeToCoverage(recipient.email, coverage);
	const notice = degradeToCoverage(recipient.notice, coverage);

	const replaced = new Set<PDFRef>();
	for (const page of pdf.getPages()) {
		const { width, height } = page.getSize();

		// A diagonal, low-opacity band across the middle: survives cropping the
		// margins, which is the obvious way to remove a footer.
		//
		// The width bound is measured unrotated, which is conservative rather
		// than exact: a band at 30° takes cos 30° of its length horizontally, so
		// a line that fits flat certainly fits rotated.
		page.drawText(band, {
			x: width * 0.12,
			y: height * 0.42,
			size: fitSize(font, band, 42, width * 0.88),
			font,
			color: rgb(0.6, 0.6, 0.6),
			opacity: 0.18,
			rotate: degrees(30)
		});

		// The identifying line, small and along the bottom margin.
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

	// The delivery's identifier also goes in the trailer, where a re-save keeps it after the
	// visible stamp is gone; `document.downloaded` records the same id.
	const id = PDFHexString.of(deliveryId);
	pdf.context.trailerInfo.ID = pdf.context.obj([id, id]);

	return pdf.save();
}

/**
 * Rewrites the page's content streams and the stamp as one stream, so the stamp is not an object
 * that can be dropped on its own; the delivery id rides along as a comment. Returns the streams
 * it replaced, which must be deleted: re-pointing `/Contents` at them restores the unstamped page.
 */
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

/**
 * The name the footer draws — degraded, or the email local part when nothing of
 * the name survives.
 *
 * The degraded form attributes at least as well as the fallback would, because
 * naming the code points loses nothing: `[U+7530 U+4E2D U+592A U+90CE]` is the
 * recipient's name exactly, in a notation the face can draw. So the fallback is
 * not for an unrepresentable name — it is for a name that was never there, or
 * was only whitespace. A stamp naming a company and an address but nobody is
 * worse than a failed download.
 */
function attribution(recipient: WatermarkRecipient, coverage: ReadonlySet<number>): string {
	const name = degradeToCoverage(recipient.name.slice(0, STAMP_FIELD_MAX), coverage).trim();
	if (name.length > 0) return name;

	return recipient.email.split('@')[0]!;
}
