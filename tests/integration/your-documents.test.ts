import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	countItems,
	mayDownload,
	resolveAccess,
	resolveGrant
} from '../../src/lib/server/access/resolve';
import {
	grantedDocumentList,
	heldBackDocumentList,
	readyFileIds
} from '../../src/lib/server/access/your-documents';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrantDocument,
	accessGroup,
	document,
	documentFile,
	documentGroup,
	documentTranslation
} from '../../src/lib/server/db/schema';
import { useTestConfig } from '../helpers/config';
import {
	SeededRows,
	seedAgreement,
	seedDocument,
	seedGrant,
	seedInertGrant,
	seedRequester
} from '../setup/fixtures';

const locales = ['de', 'en'];

let db: Db;
let close: () => Promise<void>;
let requesterId: string;
const seeded = new SeededRows();

beforeAll(async () => {
	useTestConfig();
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	requesterId = await seedRequester(db);
	seeded.requesters.push(requesterId);
});

afterAll(async () => {
	await seeded.cleanUp(db);
	await close();
});

const accessNow = () => resolveAccess(db, requesterId, { locales });

/** The default locale is German. */
async function newDocument(input: { files: string[]; titles: Record<string, string> }) {
	const slug = `languages-${randomUUID().slice(0, 8)}`;
	const documentId = await seedDocument(db, { slug, tier: 'request', file: false });
	seeded.documents.push(documentId);
	const [row] = await db
		.select({ categoryId: document.categoryId })
		.from(document)
		.where(eq(document.id, documentId));
	seeded.categories.push(row!.categoryId);

	for (const [locale, title] of Object.entries(input.titles)) {
		await db.insert(documentTranslation).values({ documentId, locale, title });
	}
	const files: Record<string, string> = {};
	for (const locale of input.files) {
		const [file] = await db
			.insert(documentFile)
			.values({
				documentId,
				locale,
				version: 1,
				storageKey: randomUUID(),
				sha256: 'a'.repeat(64),
				sizeBytes: 1,
				filename: `${locale}.pdf`,
				contentType: 'application/pdf',
				isCurrent: true
			})
			.returning({ id: documentFile.id });
		files[locale] = file!.id;
	}
	return { documentId, slug, files };
}

async function granted(input: Parameters<typeof newDocument>[0]) {
	const created = await newDocument(input);
	const grantId = await seedGrant(db, { requesterId });
	seeded.grants.push(grantId);
	await db.insert(accessGrantDocument).values({ grantId, documentId: created.documentId });

	const listed = async (locale: string) => {
		const { documents } = await grantedDocumentList(db, await accessNow(), { locale });
		return documents.filter((row) => row.documentId === created.documentId);
	};
	return { ...created, grantId, listed };
}

describe('the documents a requester may download', () => {
	for (const [only, reader] of [
		['en', 'de'],
		['de', 'en'],
		['fr', 'de']
	] as const) {
		it(`offers a file that exists only in ${only} to a reader of ${reader}, and says so`, async () => {
			const { documentId, grantId, files, listed } = await granted({
				files: [only],
				titles: { de: 'Bericht', en: 'Report' }
			});
			expect(await mayDownload(db, requesterId, documentId, { locales })).toBe(true);
			expect(countItems(await resolveGrant(db, grantId, { locales })).open.documentCount).toBe(1);

			const documents = await listed(reader);
			expect(documents).toMatchObject([{ fileId: files[only], fileFallbackLocale: only }]);
			expect(readyFileIds(documents)).toEqual([files[only]]);
		});
	}

	it('offers the file in the reader’s language, once and without a label', async () => {
		const { files, listed } = await granted({
			files: ['de', 'en'],
			titles: { de: 'Bericht', en: 'Report' }
		});
		expect(await listed('en')).toMatchObject([
			{ fileId: files.en, fileFallbackLocale: null, title: 'Report', titleFallbackLocale: null }
		]);
		expect(await listed('de')).toMatchObject([{ fileId: files.de, fileFallbackLocale: null }]);
	});

	it('has no file to offer when there is none', async () => {
		const { listed } = await granted({ files: [], titles: { de: 'Bericht' } });
		expect(await listed('de')).toMatchObject([{ fileId: null, fileFallbackLocale: null }]);
	});

	it('names a document by its title in another language before its slug', async () => {
		const titled = await granted({ files: ['en'], titles: { en: 'Report' } });
		expect(await titled.listed('de')).toMatchObject([
			{ title: 'Report', titleFallbackLocale: 'en' }
		]);

		const untitled = await granted({ files: ['en'], titles: {} });
		expect(await untitled.listed('de')).toMatchObject([
			{ title: untitled.slug, titleFallbackLocale: null }
		]);
	});
});

it('names a document that is held back by its title in another language', async () => {
	const { documentId } = await newDocument({ files: [], titles: { en: 'Report' } });
	const grantId = await seedInertGrant(db, { requesterId, requires: [] });
	seeded.grants.push(grantId);
	await db.insert(accessGrantDocument).values({ grantId, documentId });

	const { unavailable } = await heldBackDocumentList(db, await accessNow(), { locale: 'de' });
	expect(unavailable).toMatchObject([
		{ documentId, title: 'Report', titleFallbackLocale: 'en', fileFallbackLocale: null }
	]);
});

describe('a document that waits for an agreement', () => {
	async function waiting(input: Parameters<typeof newDocument>[0]) {
		const created = await newDocument(input);
		const suffix = randomUUID().slice(0, 8);
		const { templateId } = await seedAgreement(db, { slug: `languages-${suffix}`, locales });
		seeded.templates.push(templateId);
		const [group] = await db
			.insert(accessGroup)
			.values({ slug: `languages-${suffix}`, position: 0, ndaTemplateId: templateId })
			.returning({ id: accessGroup.id });
		seeded.groups.push(group!.id);
		await db.insert(documentGroup).values({ documentId: created.documentId, groupId: group!.id });
		const grantId = await seedInertGrant(db, { requesterId, requires: [templateId] });
		seeded.grants.push(grantId);
		await db.insert(accessGrantDocument).values({ grantId, documentId: created.documentId });

		return async (locale: string) => {
			const held = await heldBackDocumentList(db, await accessNow(), { locale });
			return held.waiting.filter((row) => row.documentId === created.documentId);
		};
	}

	it('says that its file is in another language, and not which file it is', async () => {
		const listed = await waiting({ files: ['en'], titles: { de: 'Bericht', en: 'Report' } });

		const [row, ...others] = await listed('de');
		expect(others).toEqual([]);
		expect(row).toMatchObject({ title: 'Bericht', fileFallbackLocale: 'en' });
		expect(row).not.toHaveProperty('fileId');
		expect(row).not.toHaveProperty('sizeBytes');

		expect(await listed('en')).toMatchObject([{ fileFallbackLocale: null }]);
	});
});
