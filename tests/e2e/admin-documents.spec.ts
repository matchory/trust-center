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

// Unique per run so repeated local runs against the shared dev database do not
// collide on the slug unique constraint.
const suffix = Date.now().toString(36);

/**
 * Lifted out of the create-and-publish walk below: three cases in this file
 * only need a document to land on, and repeating the category-and-document
 * flow three times is how a fourth copy comes to disagree with the first
 * about what "a document" is. Leaves the browser on the new document's
 * editor.
 */
async function createDocument(page: Page, slug: string, tier?: string): Promise<void> {
	await gotoAdmin(page, '/de/admin/documents/categories');
	await page.getByTestId('category-name-de').fill(`Kategorie ${slug}`);
	await page.getByTestId('category-name-en').fill(`Category ${slug}`);
	await page.getByTestId('category-create').click();
	await expect(page.getByTestId(`category-row-kategorie-${slug}`)).toBeVisible();

	await gotoAdmin(page, '/de/admin/documents/new');
	// The title makes the address, so a lower-case hex title is also the slug.
	await page.getByTestId('document-title').fill(slug);
	await page.getByTestId('document-category').selectOption({ label: `Kategorie ${slug}` });
	// The create form carries the tier too, so a case needing a document that
	// does *not* start at the default gets one in the same POST rather than
	// creating and then editing.
	if (tier) await page.getByTestId('document-tier').selectOption(tier);
	await page.getByTestId('document-create').click();

	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
}

test('a category is refused without a name in the default locale', async ({ page }) => {
	// PORTAL-UNNAMED-CATEGORY: the portal lists no documents under a category it
	// cannot name, so the console refuses to save one. This deployment's default
	// locale is `de`; an English name alone is not enough.
	await signInAsAdmin(page);
	const slug = `unnamed-${suffix}`;

	await gotoAdmin(page, '/de/admin/documents/categories');
	await page.getByTestId('category-name-en').fill('Reports');
	await submitAndWait(page, 'category-create', '?/create');
	await expect(page.getByTestId('error-category-name')).toBeVisible();

	// The German name is also what the address is made from.
	await page.getByTestId('category-name-de').fill(slug);
	await submitAndWait(page, 'category-create', '?/create');
	await expect(page.getByTestId(`category-row-${slug}`)).toContainText(slug);

	// Clearing the name on the row is refused too, under that row.
	await page.getByTestId(`category-${slug}-name-de`).fill('');
	await submitAndWait(page, `category-save-${slug}`, '?/update');
	await expect(page.getByTestId(`error-category-name-${slug}`)).toBeVisible();
});

test('a category saved without any name is flagged on the list', async ({ page }) => {
	// The console can no longer produce one, so the row is written directly: the
	// shape a category saved before the refusal can still have.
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

	// A rename keeps the address the title gave it on create.
	await page.getByTestId('translation-title-de').fill('ISO 27001 Zertifikat');
	// Waited for, not just clicked: the save moves the document's updated_at, and
	// a publish sent before the page shows it carries the old one and is refused.
	await submitAndWait(page, 'translation-save', '?/saveTranslations');
	await expect(page.getByTestId('translation-title-de')).toHaveValue('ISO 27001 Zertifikat');

	await page.getByTestId('document-publish').click();
	await expect(page.getByTestId('document-status')).toHaveText('Veröffentlicht');
	// The tier is the visitor's word for it, never the database value `request`.
	await expect(page.getByText(/Zugangsstufe: /)).toContainText(
		/Zugangsstufe: (Öffentlich|Auf Anfrage|NDA erforderlich)/
	);
	await expect(page.locator('select[name="tier"] option[value="request"]')).toHaveText(
		'Auf Anfrage'
	);

	// Published, public tier, and translated — so it is now on the portal.
	await page.goto('/de/documents');
	await expect(page.getByTestId(`document-doc-${suffix}`)).toBeVisible();
});

test('a document with no translation in any served locale stays off the portal', async ({
	page
}) => {
	// The console can no longer make one: its create form asks for the title.
	// A row saved before it did still can be, so it is written directly, beside
	// a titled sibling in the same category whose arrival shows the list has
	// rendered before the untitled one's absence is read.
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
		// Deleting the category cascades to both documents.
		await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
		await close();
	}
});

test('a new document takes its address from its title, and a taken one the next number', async ({
	page
}) => {
	// Nobody types a slug on create any more. Accents are dropped rather than the
	// letter, and a second document of the same title is not refused.
	const title = `Prüfbericht Größe ${suffix}`;
	await signInAsAdmin(page);

	for (const expected of [`prufbericht-grosse-${suffix}`, `prufbericht-grosse-${suffix}-2`]) {
		await gotoAdmin(page, '/de/admin/documents/new');
		await page.getByTestId('document-title').fill(title);
		await page.getByTestId('document-category').selectOption({ index: 0 });
		await page.getByTestId('document-create').click();
		await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
		await expect(page.locator('input[name="slug"]')).toHaveValue(expected);
		await expect(page.getByTestId('translation-title-de')).toHaveValue(title);
	}
});

test('the editor shows both locales at once, and who can see the document', async ({ page }) => {
	// §9.5's adopted interpretation: translating with the source visible is the
	// actual task, so the panes are stacked rather than one tab at a time. This
	// deployment runs LOCALES=de,en, so there are two.
	const slug = `stacked-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	// Both title inputs visible, not just the active tab's.
	await expect(page.getByTestId('translation-title-de')).toBeVisible();
	await expect(page.getByTestId('translation-title-en')).toBeVisible();

	// The chips survive as status-and-anchor, keeping their frozen ids, and
	// name each language in its own words rather than by its code.
	await expect(page.getByTestId('locale-tab-de')).toContainText('Deutsch');
	await expect(page.getByTestId('locale-tab-en')).toContainText('English');
	await expect(page.locator('#locale-pane-de')).toContainText('Deutsch');

	// A6's rail.
	await expect(page.getByTestId('document-visibility')).toBeVisible();
	await expect(page.getByTestId('document-history')).toBeVisible();
});

test('taking a document down names what it would cost, and refuses until confirmed', async ({
	page
}) => {
	// §9.5's danger block. The count is the point: a confirm checkbox that says
	// nothing is a checkbox people tick without reading.
	const slug = `takedown-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	// A new document is a draft, so the block opens on its delete rung.
	const block = page.getByTestId('document-takedown');

	// Unchecked, the button is unavailable — asserted as the *refusal*, which is
	// an attribute that arrives, not a success element that is absent.
	await expect(page.getByTestId('document-delete')).toBeDisabled();

	await page.getByTestId('document-takedown-confirm').check();
	await expect(page.getByTestId('document-delete')).toBeEnabled();
	await expect(block).toBeVisible();
});

test('a published document can only be taken down, and only then deleted', async ({ page }) => {
	// `DOC-TAKEDOWN-IS-DELETE`. A6 draws this block as an unpublish and the build
	// offered a delete that destroys every stored file, behind the same wording.
	// The two rungs are what keeps the irreversible one out of reach of a single
	// mis-click on a published document.
	const slug = `ladder-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await page.getByTestId('document-publish').click();
	await expect(page.getByTestId('document-status')).toHaveText('Veröffentlicht');

	// Published: the unpublish is offered and the delete is *gone*, not merely
	// disabled — and the block says why, so the absence is explained rather than
	// discovered.
	await expect(page.getByTestId('document-archive')).toBeVisible();
	await expect(page.getByTestId('document-delete-blocked')).toBeVisible();
	await expect(page.getByTestId('document-delete')).toHaveCount(0);

	// And the refusal is the server's, not the markup's. A hidden control is not
	// a refusal: this action destroys every stored file, so a direct POST past
	// the screen has to be turned away too.
	const forced = await page.request.post(`${page.url().split('?')[0]}?/remove`, {
		form: {},
		headers: { origin: new URL(page.url()).origin }
	});
	expect(forced.status()).toBe(409);

	// Unpublished: the delete rung appears, still behind its checkbox.
	await page.getByTestId('document-archive').click();
	await expect(page.getByTestId('document-status')).toHaveText('Zurückgezogen');
	await expect(page.getByTestId('document-delete')).toBeDisabled();
	await expect(page.getByTestId('document-archive')).toHaveCount(0);
});

test('a file delete with a malformed id is refused, not a server error', async ({ page }) => {
	// The id arrives in a form field, not the path, so `[id=uuid]` does not
	// guard it; passed through, it reached Postgres as a cast error and 500ed.
	await signInAsAdmin(page);
	await createDocument(page, `bad-file-${randomUUID().slice(0, 8)}`);

	const forced = await page.request.post(`${page.url().split('?')[0]}?/deleteFile`, {
		form: { fileId: 'not-a-uuid' },
		// As a native form posts. Under Playwright's default `*/*` Kit answers
		// in JSON, where a `fail()` travels in a 200 body.
		headers: { origin: new URL(page.url()).origin, accept: 'text/html' }
	});
	expect(forced.status()).toBe(400);
});

test('the editor shows one filled button', async ({ page }) => {
	// A10, on the screen it most visibly failed on: this page had four
	// (publish, save meta, save translations, upload). §11's walk reads the nav
	// and so never saw a detail route.
	const slug = `oneprimary-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await expect(page.locator('[data-variant="primary"]')).toHaveCount(1);
});

test('a public-tier document names itself public rather than showing an empty scope', async ({
	page
}) => {
	// A `public` document is gated by no grant at all, so `ScopeSummary` (built
	// for scopes the `request`/`nda` tiers actually restrict) has nothing to
	// list and falls back to "Nothing" — which reads as an assurance of
	// restriction that isn't true. The panel must say "public", not "empty".
	// Created at `request` so the switch below is an actual transition: the
	// editor's tier `<select>` defaults to its first option, which is `public`
	// (`DOCUMENT_TIERS[0]`), and selecting `public` on a document that already
	// is one tests nothing.
	const slug = `public-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug, 'request');

	await page.getByLabel('Zugangsstufe').selectOption('public');
	await submitAndWait(page, 'document-save', '?/saveMeta');

	// Asserts the arrival of the public wording, never the absence of the
	// "Nothing" fallback — an absence assertion would pass before the save
	// response lands.
	await expect(page.getByTestId('document-visibility')).toContainText('Öffentlich');
});

test('the visibility panel warns that an unpublished document reaches nobody, tier or scope aside', async ({
	page
}) => {
	// Reachability needs both tier and status: the delivery route and the
	// portal listing both gate on `status = 'published'`, so an unpublished
	// document's scope below the caveat is not wrong, only not yet in effect.
	// A freshly created document is `draft`, which is why this is the ordinary
	// case, not an edge one.
	const slug = `draft-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await expect(page.getByTestId('document-visibility')).toContainText(
		'Nicht veröffentlicht, daher kann es im Portal niemand öffnen.'
	);

	await submitAndWait(page, 'document-publish', '?/setStatus');

	// The caveat's *absence* is the claim, and an absence assertion is satisfied
	// the instant it is evaluated — so it is only worth anything after something
	// that had to arrive. The status badge is that something. Reading the panel
	// for its scope text instead would prove nothing at all: this document is
	// `public` as well as draft, so the panel already contained "Öffentlich"
	// above the caveat before the publish.
	await expect(page.getByTestId('document-status')).toHaveText('Veröffentlicht');
	await expect(page.getByTestId('document-visibility')).not.toContainText(
		'Nicht veröffentlicht, daher kann es im Portal niemand öffnen.'
	);
});
