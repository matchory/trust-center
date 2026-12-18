import { createDeflate, createDeflateRaw, crc32 } from 'node:zlib';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

/**
 * Small files that make a parser do disproportionate work. Each is built by
 * streaming so the process that builds it never holds the inflated size: the
 * file is the size of its compressed form from start to finish.
 */

const MB = 1024 * 1024;

/** Deflates `prefix`, then `mb` MiB of `fill`, then `suffix`, one MiB at a time. */
async function deflated(
	raw: boolean,
	parts: { prefix: string; fill: number; mb: number; suffix: string }
): Promise<{ data: Buffer; crc: number; size: number }> {
	const deflate = raw ? createDeflateRaw({ level: 9 }) : createDeflate({ level: 9 });
	const out: Buffer[] = [];
	deflate.on('data', (chunk: Buffer) => out.push(chunk));
	const done = new Promise<void>((resolve, reject) => {
		deflate.on('end', resolve);
		deflate.on('error', reject);
	});

	const chunk = Buffer.alloc(MB, parts.fill);
	let crc = 0;
	let size = 0;
	const write = async (buffer: Buffer) => {
		crc = crc32(buffer, crc);
		size += buffer.length;
		if (!deflate.write(buffer)) await new Promise((resolve) => deflate.once('drain', resolve));
	};

	await write(Buffer.from(parts.prefix, 'utf8'));
	for (let index = 0; index < parts.mb; index++) await write(chunk);
	await write(Buffer.from(parts.suffix, 'utf8'));
	deflate.end();
	await done;

	return { data: Buffer.concat(out), crc, size };
}

/**
 * A questionnaire workbook a few kilobytes long, inside every inflation and
 * row bound, whose one merge range covers ten columns of every row a sheet
 * can have.
 */
export async function mergeRangeXlsx(ref = 'A3:J1048576'): Promise<Uint8Array> {
	const book = new ExcelJS.Workbook();
	const sheet = book.addWorksheet('Questions');
	sheet.addRow(['Question', 'Answer']);
	sheet.addRow(['Do you encrypt data at rest?', 'Yes.']);
	const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());

	const part = 'xl/worksheets/sheet1.xml';
	const xml = await zip.file(part)!.async('string');
	zip.file(
		part,
		xml.replace(
			'</sheetData>',
			`</sheetData><mergeCells count="1"><mergeCell ref="${ref}"/></mergeCells>`
		)
	);
	return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

/**
 * The same questionnaire with its parts rewritten: `sheet` gets the first
 * worksheet's XML, `workbook` the workbook part's. For the other elements
 * exceljs expands cell by cell, which a few bytes can make millions.
 */
export async function patchedXlsx(patch: {
	sheet?: (xml: string) => string;
	workbook?: (xml: string) => string;
}): Promise<Uint8Array> {
	const book = new ExcelJS.Workbook();
	const sheet = book.addWorksheet('Questions');
	sheet.addRow(['Question', 'Answer']);
	sheet.addRow(['Do you encrypt data at rest?', 'Yes.']);
	const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());

	for (const [part, rewrite] of [
		['xl/worksheets/sheet1.xml', patch.sheet],
		['xl/workbook.xml', patch.workbook]
	] as const) {
		if (rewrite) zip.file(part, rewrite(await zip.file(part)!.async('string')));
	}
	return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

/**
 * A .docx of `paragraphs` short paragraphs: a few hundred kilobytes of markup
 * that mammoth turns into a node per element, about a gigabyte at 150,000.
 */
export async function denseDocx(paragraphs: number): Promise<Uint8Array> {
	const zip = new JSZip();
	zip.file('[Content_Types].xml', DOCX_CONTENT_TYPES);
	zip.file('_rels/.rels', DOCX_RELS);
	zip.file(
		'word/document.xml',
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
			'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
			'<w:p><w:r><w:t>Clause.</w:t></w:r></w:p>'.repeat(paragraphs) +
			'</w:body></w:document>'
	);
	return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

/**
 * A one-page PDF carrying one object stream (`/ObjStm`, FlateDecode) whose
 * decoded body is a tiny object followed by `mb` MiB of spaces.
 */
export async function objectStreamPdf(mb: number): Promise<Uint8Array> {
	const header = '7 0 ';
	const stream = await deflated(false, {
		prefix: `${header}<< /Producer (fixture) >>`,
		fill: 0x20,
		mb,
		suffix: ''
	});

	const content = 'BT /F1 12 Tf 50 750 Td (fixture) Tj ET';
	const objects: Buffer[] = [
		Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
		Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'),
		Buffer.from(
			'3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R ' +
				'/Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>\nendobj\n'
		),
		Buffer.from(
			`4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`
		),
		Buffer.concat([
			Buffer.from(
				`5 0 obj\n<< /Type /ObjStm /N 1 /First ${header.length} /Filter /FlateDecode /Length ${stream.data.length} >>\nstream\n`
			),
			stream.data,
			Buffer.from('\nendstream\nendobj\n')
		])
	];

	const parts: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
	let offset = parts[0]!.length;
	const offsets: number[] = [];
	for (const object of objects) {
		offsets.push(offset);
		parts.push(object);
		offset += object.length;
	}
	let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const at of offsets) xref += `${String(at).padStart(10, '0')} 00000 n \n`;
	xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
	parts.push(Buffer.from(xref));

	return new Uint8Array(Buffer.concat(parts));
}

const DOCX_CONTENT_TYPES =
	'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
	'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
	'<Default Extension="xml" ContentType="application/xml"/>' +
	'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
	'<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
	'</Types>';

const DOCX_RELS =
	'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
	'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
	'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
	'</Relationships>';

/**
 * A valid .docx whose `word/document.xml` is one paragraph followed by an XML
 * comment of `mb` MiB, deflated: a file of tens of kilobytes that unpacks to
 * `mb` MiB.
 */
export async function inflatingDocx(mb: number): Promise<Uint8Array> {
	const document = await deflated(true, {
		prefix:
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
			'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
			'<w:p><w:r><w:t>Mutual non-disclosure agreement</w:t></w:r></w:p><!--',
		fill: 0x41,
		mb,
		suffix: '--></w:body></w:document>'
	});

	const entries = [
		{ name: '[Content_Types].xml', ...stored(DOCX_CONTENT_TYPES) },
		{ name: '_rels/.rels', ...stored(DOCX_RELS) },
		{ name: 'word/document.xml', method: 8, ...document }
	];

	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const entry of entries) {
		const name = Buffer.from(entry.name, 'utf8');
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(entry.method, 8);
		local.writeUInt32LE(entry.crc, 14);
		local.writeUInt32LE(entry.data.length, 18);
		local.writeUInt32LE(entry.size, 22);
		local.writeUInt16LE(name.length, 26);

		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(entry.method, 10);
		central.writeUInt32LE(entry.crc, 16);
		central.writeUInt32LE(entry.data.length, 20);
		central.writeUInt32LE(entry.size, 24);
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(offset, 42);

		locals.push(local, name, entry.data);
		centrals.push(central, name);
		offset += local.length + name.length + entry.data.length;
	}
	const central = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(central.length, 12);
	end.writeUInt32LE(offset, 16);

	return new Uint8Array(Buffer.concat([...locals, central, end]));
}

function stored(text: string): { method: number; data: Buffer; crc: number; size: number } {
	const data = Buffer.from(text, 'utf8');
	return { method: 0, data, crc: crc32(data), size: data.length };
}
