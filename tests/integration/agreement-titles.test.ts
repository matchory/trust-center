import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { ndaTemplate, ndaTemplateTranslation } from '../../src/lib/server/db/schema';
import {
	agreementTitles,
	attachmentDisposition,
	recordFilename
} from '../../src/lib/server/nda/names';

let db: Db;
let close: () => Promise<void>;
const created: string[] = [];

beforeAll(() => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
});

afterAll(async () => {
	if (created.length > 0) await db.delete(ndaTemplate).where(inArray(ndaTemplate.id, created));
	await close();
});

async function template(names: Record<string, string>): Promise<string> {
	const [row] = await db
		.insert(ndaTemplate)
		.values({ slug: `titles-${randomUUID()}` })
		.returning({ id: ndaTemplate.id });
	created.push(row!.id);
	const entries = Object.entries(names);
	if (entries.length > 0) {
		await db
			.insert(ndaTemplateTranslation)
			.values(entries.map(([locale, name]) => ({ templateId: row!.id, locale, name })));
	}
	return row!.id;
}

describe('agreementTitles', () => {
	it('names an agreement in the reader’s language, else another, else the generic word', async () => {
		const both = await template({ de: 'Geheimhaltung', en: 'Confidentiality' });
		const germanOnly = await template({ de: 'Geheimhaltung' });
		const unnamed = await template({});

		const en = await agreementTitles(db, [both, germanOnly, unnamed], 'en');
		expect(en.get(both)).toBe('Confidentiality');
		expect(en.get(germanOnly)).toBe('Geheimhaltung');
		expect(en.get(unnamed)).toBe('Agreement');
		expect((await agreementTitles(db, [unnamed], 'de')).get(unnamed)).toBe('Vereinbarung');
	});
});

describe('recordFilename', () => {
	it('is the title, the version and a word in the reader’s language', () => {
		expect(recordFilename('Geheimhaltung', 2, 'de')).toBe(
			'Geheimhaltung v2 (Zustimmungsnachweis).pdf'
		);
		expect(recordFilename('NDA', 1, 'en')).toBe('NDA v1 (acceptance record).pdf');
	});

	it('keeps a slash in operator text from reaching a file system as a path', () => {
		expect(recordFilename('Terms/Conditions', 1, 'en')).toBe(
			'Terms-Conditions v1 (acceptance record).pdf'
		);
	});

	it('drops what Windows refuses in a file name', () => {
		expect(recordFilename('NDA: "Final" <v2>? *|', 1, 'en')).toBe(
			'NDA Final v2 v1 (acceptance record).pdf'
		);
		expect(recordFilename(' ?* ', 3, 'de')).toBe('Vereinbarung v3 (Zustimmungsnachweis).pdf');
	});
});

describe('a long title', () => {
	it.each([
		['of emoji', '\u{1F512}'.repeat(200)],
		['of umlauts', 'ä'.repeat(400)],
		['whose cut falls inside a pair', `x${'\u{1F512}'.repeat(200)}`]
	])('%s still gives a name a file system takes and a header can carry', (_what, title) => {
		const filename = recordFilename(title, 12, 'de');
		expect(Buffer.byteLength(filename)).toBeLessThanOrEqual(255);
		expect(filename.isWellFormed()).toBe(true);
		expect(filename).toMatch(/ v12 \(Zustimmungsnachweis\)\.pdf$/);
		expect(() => attachmentDisposition(filename)).not.toThrow();
	});
});

describe('attachmentDisposition', () => {
	it('encodes per RFC 8187 and adds a plain ASCII fallback', () => {
		expect(attachmentDisposition('Geheimhaltung v2 (Zustimmungsnachweis).pdf')).toBe(
			`attachment; filename="Geheimhaltung v2 (Zustimmungsnachweis).pdf"; filename*=UTF-8''Geheimhaltung%20v2%20%28Zustimmungsnachweis%29.pdf`
		);
		expect(attachmentDisposition("Ärzte's Vertrag*.pdf")).toBe(
			`attachment; filename="Arzte's Vertrag*.pdf"; filename*=UTF-8''%C3%84rzte%27s%20Vertrag%2A.pdf`
		);
		expect(attachmentDisposition('合同.pdf')).toBe(
			`attachment; filename="__.pdf"; filename*=UTF-8''%E5%90%88%E5%90%8C.pdf`
		);
	});
});
