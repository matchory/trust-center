import {
	decodePDFRawStream,
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFName,
	PDFRawStream,
	PDFRef
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { stampPdf } from '../../src/lib/server/delivery/watermark';
import { textPdf } from '../helpers/pdf';
import { everyText, sizedRuns, trailerId } from '../helpers/pdf-runs';

const FONT_DIR = './assets/fonts';
const DELIVERY_ID = '5f0c2a9e7d4b41e8a3c6b2d1f0e9a8b7';
/** Every stamp is bounded by what its content streams inflate to. */
const BOUND = 64 * 1024 * 1024;

const recipient = {
	name: 'A Person',
	company: 'Acme GmbH',
	email: 'a.person@acme.example',
	at: new Date('2026-08-29T10:00:00Z'),
	notice: 'Confidential — provided under access grant.'
};

/** The decoded bytes of each stream a page draws from, in order. */
function pageStreams(pdf: PDFDocument, index: number): { ref: PDFRef; text: string }[] {
	const node = pdf.getPage(index).node;
	const contents = node.get(PDFName.of('Contents'));
	const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
	return refs
		.filter((ref): ref is PDFRef => ref instanceof PDFRef)
		.map((ref) => {
			const stream = pdf.context.lookup(ref);
			if (!(stream instanceof PDFRawStream)) throw new Error('a content stream that is not one');
			return { ref, text: Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1') };
		});
}

/** Deletes the Font and ExtGState entries the original page did not name, with their objects. */
function dropAddedResources(pdf: PDFDocument, before: PDFDocument, index: number): string[] {
	const dropped: string[] = [];
	const resources = pdf.getPage(index).node.Resources();
	const original = before.getPage(index).node.Resources();
	for (const kind of ['Font', 'ExtGState']) {
		const added = resources?.lookupMaybe(PDFName.of(kind), PDFDict);
		const had = original?.lookupMaybe(PDFName.of(kind), PDFDict);
		for (const [name, value] of added?.entries() ?? []) {
			if (had?.has(name)) continue;
			added!.delete(name);
			if (value instanceof PDFRef) pdf.context.delete(value);
			dropped.push(name.asString());
		}
	}
	return dropped;
}

/**
 * What any holder of the file can do with a general-purpose PDF library: keep
 * only the content streams the unstamped document had, drop every resource the
 * stamp brought with it, and delete the objects nothing points at any more.
 */
async function stripAddedStreams(original: Uint8Array, stamped: Uint8Array): Promise<Uint8Array> {
	const before = await PDFDocument.load(original);
	const pdf = await PDFDocument.load(stamped);

	for (let index = 0; index < pdf.getPageCount(); index++) {
		const kept = new Set(pageStreams(before, index).map((stream) => stream.text));
		const streams = pageStreams(pdf, index);
		const keep = streams.filter((stream) => kept.has(stream.text));
		for (const stream of streams) if (!keep.includes(stream)) pdf.context.delete(stream.ref);
		pdf
			.getPage(index)
			.node.set(PDFName.of('Contents'), pdf.context.obj(keep.map((stream) => stream.ref)));
		dropAddedResources(pdf, before, index);
	}

	return pdf.save();
}

/**
 * The next step up: edit the content itself, cutting every text object drawn in
 * a font the original page did not have, which takes the whole visible stamp.
 */
async function stripStampText(original: Uint8Array, stamped: Uint8Array): Promise<Uint8Array> {
	const before = await PDFDocument.load(original);
	const pdf = await PDFDocument.load(stamped);

	for (let index = 0; index < pdf.getPageCount(); index++) {
		const content = pageStreams(pdf, index)
			.map((stream) => stream.text)
			.join('\n');
		const fonts = dropAddedResources(pdf, before, index).filter((name) => content.includes(name));
		const cleaned = content.replace(/BT[\s\S]*?ET/g, (block) =>
			fonts.some((font) => block.includes(`${font} `)) ? '' : block
		);
		const ref = pdf.context.register(pdf.context.flateStream(Buffer.from(cleaned, 'latin1')));
		for (const stream of pageStreams(pdf, index)) pdf.context.delete(stream.ref);
		pdf.getPage(index).node.set(PDFName.of('Contents'), ref);
	}

	return pdf.save();
}

describe('the watermark attributes a gated file to its recipient', () => {
	it('cannot be dropped as a content stream of its own', async () => {
		const original = await textPdf([{ text: 'Quarterly control figures', size: 12 }]);
		const stamped = await stampPdf(original, FONT_DIR, recipient, DELIVERY_ID, BOUND);
		expect(everyText(await PDFDocument.load(stamped))).toContain(recipient.email);

		// Dropping every stream the original did not have takes the page with it.
		const stripped = everyText(await PDFDocument.load(await stripAddedStreams(original, stamped)));
		expect(
			stripped.includes('Quarterly control figures') && !stripped.includes(recipient.email)
		).toBe(false);
	});

	it('leaves no unstamped copy of the page content in the file', async () => {
		// Otherwise pointing `/Contents` back at it restores the unstamped page.
		const original = await textPdf([{ text: 'Quarterly control figures', size: 12 }]);
		const originals = new Set(
			pageStreams(await PDFDocument.load(original), 0).map((stream) => stream.text)
		);
		const pdf = await PDFDocument.load(
			await stampPdf(original, FONT_DIR, recipient, DELIVERY_ID, BOUND)
		);

		for (const [, object] of pdf.context.enumerateIndirectObjects()) {
			if (!(object instanceof PDFRawStream)) continue;
			const text = Buffer.from(decodePDFRawStream(object).decode()).toString('latin1');
			expect(originals.has(text)).toBe(false);
		}
	});

	it('still carries the delivery id once the visible stamp is cut out', async () => {
		const original = await textPdf([{ text: 'Quarterly control figures', size: 12 }]);
		const stamped = await stampPdf(original, FONT_DIR, recipient, DELIVERY_ID, BOUND);

		const cut = await PDFDocument.load(await stripStampText(original, stamped));
		const text = everyText(cut);

		// A usable copy with the stamp gone: this is the leak the id exists for.
		expect(text).toContain('Quarterly control figures');
		expect(text).not.toContain(recipient.email);
		expect(trailerId(cut)).toBe(DELIVERY_ID);
		expect(text).toContain(DELIVERY_ID);
	});

	it("draws the requester's own verified address legibly, and nobody else's more prominently", async () => {
		// Name and company are whatever the requester typed; only the email was verified.
		const self = {
			...recipient,
			name: `Other Person${' .'.repeat(6000)}`,
			company: 'Other Person - Other Co - other@elsewhere.example',
			email: 'a@corp.example'
		};
		const stamped = await PDFDocument.load(
			await stampPdf(
				await textPdf([{ text: 'Report', size: 12 }]),
				FONT_DIR,
				self,
				DELIVERY_ID,
				BOUND
			)
		);
		const runs = sizedRuns(stamped);

		const own = Math.max(
			0,
			...runs.filter((run) => run.text.includes(self.email)).map((r) => r.size)
		);
		// Six points is about the smallest print anybody reads without a loupe.
		expect.soft(own, 'largest size the verified address is drawn at').toBeGreaterThanOrEqual(6);
		expect
			.soft(
				runs
					.filter((run) => run.size > own && run.text.includes('other@elsewhere.example'))
					.map((run) => `${run.size.toFixed(1)} pt: ${run.text}`),
				'another address drawn larger than the recipient’s own'
			)
			.toEqual([]);
		// No identity line shrinks below legibility, however long what was typed.
		expect(Math.min(...runs.map((run) => run.size))).toBeGreaterThanOrEqual(6);
	});
});
