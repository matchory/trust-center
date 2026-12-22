import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { eq, like } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { documentCategory, documentFile } from '../../src/lib/server/db/schema';
import {
	draftVersion,
	gotoAdmin,
	signInAsAdmin,
	submitAndWait,
	uploadFile
} from '../helpers/admin';
import { blankPdf } from '../helpers/pdf';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

const MAX_PAGES = 5;
const MAX_BYTES = 1024 * 1024;

let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await closeDb();
});

async function emptyDocument(page: import('@playwright/test').Page): Promise<string> {
	const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;

	await gotoAdmin(page, '/de/admin/documents/categories');
	await page.getByTestId('category-name-de').fill(`Kategorie ${stamp}`);
	await page.getByTestId('category-name-en').fill(`Category ${stamp}`);
	await submitAndWait(page, 'category-create', '?/create');

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-title').fill(`upload-doc-${stamp}`);
	await page.getByTestId('document-category').selectOption({ label: `Kategorie ${stamp}` });
	await page.getByTestId('document-tier-request').click();
	await submitAndWait(page, 'save-bar-save', '/admin/documents/new');
	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);

	return page.url().split('/').pop()!;
}

const upload = (page: import('@playwright/test').Page, name: string, buffer: Buffer) =>
	uploadFile(page, 'de', { name, buffer });

test('an operator uploads a PDF and it becomes the current file', async ({ page }) => {
	await signInAsAdmin(page);
	const documentId = await emptyDocument(page);

	await upload(page, 'report.pdf', Buffer.from(await blankPdf(2)));

	const files = await db.select().from(documentFile).where(eq(documentFile.documentId, documentId));

	expect(files).toHaveLength(1);
	expect(files[0]!.filename).toBe('report.pdf');
	expect(files[0]!.isCurrent).toBe(true);
	expect(files[0]!.version).toBe(1);

	await gotoAdmin(page, `/de/admin/documents/${documentId}`);
	await expect(page.getByText('report.pdf', { exact: true })).toBeVisible();
});

test('a replacement upload supersedes the previous file', async ({ page }) => {
	await signInAsAdmin(page);
	const documentId = await emptyDocument(page);

	await upload(page, 'v1.pdf', Buffer.from(await blankPdf(2)));
	await upload(page, 'v2.pdf', Buffer.from(await blankPdf(3)));

	const files = await db
		.select()
		.from(documentFile)
		.where(eq(documentFile.documentId, documentId))
		.orderBy(documentFile.version);

	expect(files).toHaveLength(2);

	const [first, second] = files;
	expect(first!.filename).toBe('v1.pdf');
	expect(first!.version).toBe(1);
	expect(first!.isCurrent, 'the superseded file must no longer be current').toBe(false);

	expect(second!.filename).toBe('v2.pdf');
	expect(second!.version).toBe(2);
	expect(second!.isCurrent).toBe(true);
	expect(second!.pageCount).toBe(3);

	expect(files.filter((file) => file.isCurrent)).toHaveLength(1);

	await gotoAdmin(page, `/de/admin/documents/${documentId}`);
	await expect(page.getByRole('listitem').filter({ hasText: 'v2.pdf' })).toContainText('Aktuell');
	await expect(page.getByRole('listitem').filter({ hasText: 'v1.pdf' })).not.toContainText(
		'Aktuell'
	);
});

test('an over-cap page count is refused with the reason, not a 500', async ({ page }) => {
	await signInAsAdmin(page);
	const documentId = await emptyDocument(page);

	await upload(page, 'too-many-pages.pdf', Buffer.from(await blankPdf(MAX_PAGES + 1)));

	await expect(page.getByTestId('file-refused')).toHaveText(
		`Dieses PDF hat mehr als ${MAX_PAGES} Seiten.`
	);
	expect(
		await db.select().from(documentFile).where(eq(documentFile.documentId, documentId))
	).toHaveLength(0);
});

test('an over-size file is refused the same way', async ({ page }) => {
	await signInAsAdmin(page);
	const documentId = await emptyDocument(page);

	const padded = Buffer.concat([
		Buffer.from(await blankPdf(1)),
		Buffer.from(`\n% ${'x'.repeat(MAX_BYTES)}\n`)
	]);

	await upload(page, 'too-large.pdf', padded);

	await expect(page.getByTestId('file-refused')).toHaveText('Diese Datei ist größer als 1 MB.');
	expect(
		await db.select().from(documentFile).where(eq(documentFile.documentId, documentId))
	).toHaveLength(0);
});

test('a name somebody already used gets the next free address rather than 500ing', async ({
	page
}) => {
	await signInAsAdmin(page);
	const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;

	for (const name of [`dupe-cat-${stamp}`, `dupe-cat-${stamp}`]) {
		await gotoAdmin(page, '/de/admin/documents/categories');
		await page.getByTestId('category-name-de').fill(name);
		await page.getByTestId('category-name-en').fill(`Category ${stamp}`);
		await submitAndWait(page, 'category-create', '?/create');
	}

	await expect(page.getByTestId(`category-row-dupe-cat-${stamp}`)).toBeVisible();
	await expect(page.getByTestId(`category-row-dupe-cat-${stamp}-2`)).toBeVisible();
	expect(
		await db
			.select()
			.from(documentCategory)
			.where(like(documentCategory.slug, `dupe-cat-${stamp}%`))
	).toHaveLength(2);
});

test('the import route refuses a pdf over the page cap', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));

	await page.getByTestId('import-file-de').setInputFiles({
		name: 'huge.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from(await blankPdf(MAX_PAGES + 1))
	});

	await submitAndWait(page, 'import-submit-de', '?/import');
	await expect(page.getByTestId('import-error')).toBeVisible();
});

test('the import route refuses a scan', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));

	await page.getByTestId('import-file-de').setInputFiles({
		name: 'scan.pdf',
		mimeType: 'application/pdf',
		buffer: Buffer.from(await blankPdf())
	});

	await submitAndWait(page, 'import-submit-de', '?/import');
	await expect(page.getByTestId('import-error')).toBeVisible();
});
