import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { ndaTemplate, ndaTemplateTranslation } from '../../src/lib/server/db/schema';
import { agreementTitles, recordFilename } from '../../src/lib/server/nda/names';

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
		// Never the slug, never the id.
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
});
