import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb } from '../../src/lib/server/db';
import { documentCategory } from '../../src/lib/server/db/schema';
import {
	createCategory,
	createDocument as insertDocument,
	setCategoryTranslation,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

const suffix = Date.now().toString(36);

async function createDocument(page: Page, slug: string, tier?: string): Promise<void> {
	await gotoAdmin(page, '/de/admin/documents/categories');
	await page.getByTestId('category-name-de').fill(`Kategorie ${slug}`);
	await page.getByTestId('category-name-en').fill(`Category ${slug}`);
	await page.getByTestId('category-create').click();
	await expect(page.getByTestId(`category-row-kategorie-${slug}`)).toBeVisible();

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-title').fill(slug);
	await page.getByTestId('document-category').selectOption({ label: `Kategorie ${slug}` });
	if (tier) await page.getByTestId('document-tier').selectOption(tier);
	await page.getByTestId('document-create').click();

	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
}

test('a category is refused without a name in the default locale', async ({ page }) => {
	await signInAsAdmin(page);
	const slug = `unnamed-${suffix}`;

	await gotoAdmin(page, '/de/admin/documents/categories');
	await page.getByTestId('category-name-en').fill('Reports');
	await submitAndWait(page, 'category-create', '?/create');
	await expect(page.getByTestId('error-category-name')).toBeVisible();

	await page.getByTestId('category-name-de').fill(slug);
	await submitAndWait(page, 'category-create', '?/create');
	await expect(page.getByTestId(`category-row-${slug}`)).toContainText(slug);

	await page.getByTestId(`category-${slug}-name-de`).fill('');
	await submitAndWait(page, `category-save-${slug}`, '?/update');
	await expect(page.getByTestId(`error-category-name-${slug}`)).toBeVisible();
});

test('a category saved without any name is flagged on the list', async ({ page }) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl)
		throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
	const { db, close } = createDb(databaseUrl);
	const slug = `nameless-${suffix}`;
	const [row] = await db
		.insert(documentCategory)
		.values({ slug })
		.returning({ id: documentCategory.id });

	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/documents/categories');
		await expect(page.getByTestId(`category-unnamed-${slug}`)).toBeVisible();
	} finally {
		await db.delete(documentCategory).where(eq(documentCategory.id, row!.id));
		await close();
	}
});

test('an admin can create a category, a document, and publish it', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/documents/categories');
	await page.getByTestId('category-name-de').fill(`Zertifikate ${suffix}`);
	await page.getByTestId('category-name-en').fill('Certificates');
	await page.getByTestId('category-create').click();
	await expect(page.getByTestId(`category-row-zertifikate-${suffix}`)).toContainText(
		`Zertifikate ${suffix}`
	);

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-title').fill(`doc-${suffix}`);
	await page.getByTestId('document-category').selectOption({ label: `Zertifikate ${suffix}` });
	await page.getByTestId('document-create').click();

	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-title-de').fill('ISO 27001 Zertifikat');
	// The save moves `updated_at`: a publish sent before the page shows it is refused as stale.
	await submitAndWait(page, 'translation-save', '?/saveTranslations');
	await expect(page.getByTestId('translation-title-de')).toHaveValue('ISO 27001 Zertifikat');

	await page.getByTestId('document-publish').click();
	await expect(page.getByTestId('document-status')).toHaveText('Veröffentlicht');
	await expect(page.getByText(/Zugangsstufe: /)).toContainText(
		/Zugangsstufe: (Öffentlich|Auf Anfrage|NDA erforderlich)/
	);
	await expect(page.locator('select[name="tier"] option[value="request"]')).toHaveText(
		'Auf Anfrage'
	);

	await page.goto('/de/documents');
	await expect(page.getByTestId(`document-doc-${suffix}`)).toBeVisible();
});

test('a document with no translation in any served locale stays off the portal', async ({
	page
}) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl)
		throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
	const { db, close } = createDb(databaseUrl);
	const categoryId = await createCategory(db, { slug: `untitled-cat-${suffix}`, position: 99 });

	try {
		await setCategoryTranslation(db, categoryId, 'de', { name: `Ohne Titel ${suffix}` });
		const titled = await insertDocument(db, {
			slug: `titled-${suffix}`,
			categoryId,
			tier: 'public'
		});
		await setDocumentTranslation(db, titled, 'de', { title: `Mit Titel ${suffix}`, summary: null });
		await updateDocument(db, titled, { status: 'published' });
		const untitled = await insertDocument(db, {
			slug: `untitled-${suffix}`,
			categoryId,
			tier: 'public'
		});
		await updateDocument(db, untitled, { status: 'published' });

		await page.goto('/de/documents');
		await expect(page.getByTestId(`document-titled-${suffix}`)).toBeVisible();
		await expect(page.getByTestId(`document-untitled-${suffix}`)).toHaveCount(0);
	} finally {
		await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
		await close();
	}
});

test('a new document takes its address from its title, and a taken one the next number', async ({
	page
}) => {
	const title = `Prüfbericht Größe ${suffix}`;
	await signInAsAdmin(page);
	// A category of its own: another spec may delete the first one listed before this one saves.
	const own = `numbered-${suffix}`;
	await createDocument(page, own);

	for (const expected of [`prufbericht-grosse-${suffix}`, `prufbericht-grosse-${suffix}-2`]) {
		await gotoAdmin(page, '/de/admin/documents/new');
		await page.getByTestId('document-title').fill(title);
		await page.getByTestId('document-category').selectOption({ label: `Kategorie ${own}` });
		await page.getByTestId('document-create').click();
		await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
		await expect(page.locator('input[name="slug"]')).toHaveValue(expected);
		await expect(page.getByTestId('translation-title-de')).toHaveValue(title);
	}
});

test('the editor shows both locales at once, and who can see the document', async ({ page }) => {
	const slug = `stacked-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await expect(page.getByTestId('translation-title-de')).toBeVisible();
	await expect(page.getByTestId('translation-title-en')).toBeVisible();

	await expect(page.getByTestId('locale-tab-de')).toContainText('Deutsch');
	await expect(page.getByTestId('locale-tab-en')).toContainText('English');
	await expect(page.locator('#locale-pane-de')).toContainText('Deutsch');

	await expect(page.getByTestId('document-visibility')).toBeVisible();
	await expect(page.getByTestId('document-history')).toBeVisible();
});

test('taking a document down names what it would cost, and refuses until confirmed', async ({
	page
}) => {
	const slug = `takedown-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	const block = page.getByTestId('document-takedown');

	await expect(page.getByTestId('document-delete')).toBeDisabled();

	await page.getByTestId('document-takedown-confirm').check();
	await expect(page.getByTestId('document-delete')).toBeEnabled();
	await expect(block).toBeVisible();
});

test('a published document can only be taken down, and only then deleted', async ({ page }) => {
	const slug = `ladder-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await page.getByTestId('document-publish').click();
	await expect(page.getByTestId('document-status')).toHaveText('Veröffentlicht');

	await expect(page.getByTestId('document-archive')).toBeVisible();
	await expect(page.getByTestId('document-delete-blocked')).toBeVisible();
	await expect(page.getByTestId('document-delete')).toHaveCount(0);

	const forced = await page.request.post(`${page.url().split('?')[0]}?/remove`, {
		form: {},
		headers: { origin: new URL(page.url()).origin }
	});
	expect(forced.status()).toBe(409);

	await page.getByTestId('document-archive').click();
	await expect(page.getByTestId('document-status')).toHaveText('Zurückgezogen');
	await expect(page.getByTestId('document-delete')).toBeDisabled();
	await expect(page.getByTestId('document-archive')).toHaveCount(0);
});

test('a file delete with a malformed id is refused, not a server error', async ({ page }) => {
	await signInAsAdmin(page);
	await createDocument(page, `bad-file-${randomUUID().slice(0, 8)}`);

	const forced = await page.request.post(`${page.url().split('?')[0]}?/deleteFile`, {
		form: { fileId: 'not-a-uuid' },
		// For Playwright's default `*/*`, SvelteKit answers in JSON, where a `fail()` travels in a 200.
		headers: { origin: new URL(page.url()).origin, accept: 'text/html' }
	});
	expect(forced.status()).toBe(400);
});

test('the editor shows one filled button', async ({ page }) => {
	const slug = `oneprimary-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await expect(page.locator('[data-variant="primary"]')).toHaveCount(1);
});

test('a public-tier document names itself public rather than showing an empty scope', async ({
	page
}) => {
	// Created gated, so that selecting `public` below is a change.
	const slug = `public-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug, 'request');

	await page.getByLabel('Zugangsstufe').selectOption('public');
	await submitAndWait(page, 'document-save', '?/saveMeta');

	await expect(page.getByTestId('document-visibility')).toContainText('Öffentlich');
});

test('the visibility panel warns that an unpublished document reaches nobody, tier or scope aside', async ({
	page
}) => {
	const slug = `draft-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await expect(page.getByTestId('document-visibility')).toContainText(
		'Nicht veröffentlicht, daher kann es im Portal niemand öffnen.'
	);

	await submitAndWait(page, 'document-publish', '?/setStatus');

	// The badge first, so the caveat's absence is read after the publish landed.
	await expect(page.getByTestId('document-status')).toHaveText('Veröffentlicht');
	await expect(page.getByTestId('document-visibility')).not.toContainText(
		'Nicht veröffentlicht, daher kann es im Portal niemand öffnen.'
	);
});
