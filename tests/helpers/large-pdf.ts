import { randomBytes } from 'node:crypto';
import { PDFDocument, PDFName } from 'pdf-lib';

/** 25 MB: 1,000 pages, 100,000 further objects and images that do not compress. */
export async function largePdf(): Promise<Uint8Array> {
	const pdf = await PDFDocument.create();
	for (let index = 0; index < 1000; index++) {
		const page = pdf.addPage([595, 842]);
		const image = pdf.context.register(
			pdf.context.flateStream(randomBytes(17_000), {
				Type: 'XObject',
				Subtype: 'Image',
				Width: 100,
				Height: 170,
				ColorSpace: 'DeviceGray',
				BitsPerComponent: 8
			})
		);
		page.node.setXObject(PDFName.of('Im0'), image);
	}
	for (let index = 0; index < 100_000; index++) {
		pdf.context.register(pdf.context.obj({ Index: index, Name: `Item${index}` }));
	}
	return pdf.save({ useObjectStreams: false });
}
