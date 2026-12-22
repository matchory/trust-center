import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb } from '../../src/lib/server/db';
import { auditEvent, document, documentCategory } from '../../src/lib/server/db/schema';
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
	await gotoAdmin(page, '/de/admin/documents/categories?new');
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
	if (tier) await page.getByTestId(`document-tier-${tier}`).click();
	await page.getByTestId('save-bar-save').click();

	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
}

test('a category is refused without a name in the default locale', async ({ page }) => {
	// PORTAL-UNNAMED-CATEGORY: the portal lists no documents under a category it
	// cannot name, so the console refuses to save one. This deployment's default
	// locale is `de`; an English name alone is not enough.
	await signInAsAdmin(page);
	const slug = `unnamed-${suffix}`;

	await gotoAdmin(page, '/de/admin/documents/categories?new');
	await page.getByTestId('category-name-en').fill('Reports');
	await submitAndWait(page, 'category-create', '?/create');
	await expect(page.getByTestId('error-category-name')).toBeVisible();

	// The German name is also what the address is made from.
	await page.getByTestId('category-name-de').fill(slug);
	await submitAndWait(page, 'category-create', '?/create');
	await expect(page.getByTestId(`category-row-${slug}`)).toContainText(slug);

	// Clearing the name in the category's editor is refused too, under the field.
	await page.getByTestId(`category-row-${slug}`).getByRole('link').click();
	await page.getByTestId('category-name-de').fill('');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('error-category-name')).toBeVisible();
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

	await gotoAdmin(page, '/de/admin/documents/categories?new');
	await page.getByTestId('category-name-de').fill(`Zertifikate ${suffix}`);
	await page.getByTestId('category-name-en').fill('Certificates');
	await page.getByTestId('category-create').click();
	await expect(page.getByTestId(`category-row-zertifikate-${suffix}`)).toContainText(
		`Zertifikate ${suffix}`
	);

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-title').fill(`doc-${suffix}`);
	await page.getByTestId('document-category').selectOption({ label: `Zertifikate ${suffix}` });
	// The tier is the visitor's word for it, never the database value `request`.
	await expect(page.getByTestId('document-tier-request')).toHaveText('Auf Anfrage');
	await page.getByTestId('save-bar-save').click();

	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);

	// A rename keeps the address the title gave it on create.
	await page.getByTestId('translation-title-de').fill('ISO 27001 Zertifikat');
	// Waited for, not just clicked: the save moves the document's updated_at, and
	// a publish sent before the page shows it carries the old one and is refused.
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('translation-title-de')).toHaveValue('ISO 27001 Zertifikat');

	await submitAndWait(page, 'publish-toggle', '?/setPublished');
	await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht');
	await expect(page.getByTestId('document-tier-public')).toHaveText('Öffentlich');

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
		await page.getByTestId('save-bar-save').click();
		await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
		await expect(page.locator('input[name="slug"]')).toHaveValue(expected);
		await expect(page.getByTestId('translation-title-de')).toHaveValue(title);
	}
});

test('the editor names each language, and who can see the document', async ({ page }) => {
	const slug = `tabs-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	// One tab per language, named in its own words rather than by its code.
	await expect(page.getByTestId('locale-tab-de')).toContainText('Deutsch');
	await expect(page.getByTestId('locale-tab-en')).toContainText('English');
	await page.getByTestId('locale-tab-en').click();
	await expect(page.getByTestId('translation-title-en')).toBeVisible();

	// The rail, and a file panel per language named by the language.
	await expect(page.getByTestId('document-visibility')).toBeVisible();
	await expect(page.getByTestId('history')).toBeVisible();
	await expect(page.getByTestId('document-files-en')).toContainText(
		'Noch keine Datei auf Englisch.'
	);
});

test('deleting a draft says what it removes, and nothing happens without a yes', async ({
	page
}) => {
	const slug = `takedown-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);
	const path = new URL(page.url()).pathname;

	let message = '';
	page.once('dialog', (dialog) => {
		message = dialog.message();
		void dialog.dismiss();
	});
	await page.getByTestId('delete').click();
	await expect.poll(() => message).toContain('mit allen Übersetzungen und Dateien löschen?');
	expect(message).toContain(slug);
	await expect(page).toHaveURL(new RegExp(`${path}$`));

	page.once('dialog', (dialog) => void dialog.accept());
	await page.getByTestId('delete').click();
	await expect(page).toHaveURL(/\/de\/admin\/documents$/);
});

test('a published document can only be taken down, and only then deleted', async ({ page }) => {
	// `DOC-TAKEDOWN-IS-DELETE`. A6 draws this block as an unpublish and the build
	// offered a delete that destroys every stored file, behind the same wording.
	// The two rungs are what keeps the irreversible one out of reach of a single
	// mis-click on a published document.
	const slug = `ladder-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await submitAndWait(page, 'publish-toggle', '?/setPublished');
	await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht');

	// Published: the unpublish is offered, with what it costs, and the delete is
	// *gone*, not merely disabled; the rail says why.
	await expect(page.getByTestId('publish-toggle')).toHaveText('Zurückziehen');
	await expect(page.getByTestId('publish-note')).toContainText('Keine aktive Freigabe umfasst es.');
	await expect(page.getByTestId('document-delete-blocked')).toBeVisible();
	await expect(page.getByTestId('delete')).toHaveCount(0);

	// And the refusal is the server's, not the markup's. A hidden control is not
	// a refusal: this action destroys every stored file, so a direct POST past
	// the screen has to be turned away too.
	const forced = await page.request.post(`${page.url().split('?')[0]}?/remove`, {
		form: {},
		headers: { origin: new URL(page.url()).origin }
	});
	expect(forced.status()).toBe(409);

	// Taken down: the delete rung appears, still behind its confirmation, and
	// the rail says what taken down means.
	await submitAndWait(page, 'publish-toggle', '?/setPublished');
	await expect(page.getByTestId('editor-state')).toHaveText('Zurückgezogen');
	await expect(page.getByTestId('publish-sentence')).toContainText(
		'Zurückgezogen: im Portal nicht zu sehen'
	);
	await expect(page.getByTestId('delete')).toBeVisible();
	await expect(page.getByTestId('publish-toggle')).toHaveText('Veröffentlichen');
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

	await page.getByTestId('document-tier-public').click();
	await submitAndWait(page, 'save-bar-save', '?/save');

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

	await submitAndWait(page, 'publish-toggle', '?/setPublished');

	// The caveat's *absence* is the claim, and an absence assertion is satisfied
	// the instant it is evaluated — so it is only worth anything after something
	// that had to arrive. The status badge is that something. Reading the panel
	// for its scope text instead would prove nothing at all: this document is
	// `public` as well as draft, so the panel already contained "Öffentlich"
	// above the caveat before the publish.
	await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht');
	await expect(page.getByTestId('document-visibility')).not.toContainText(
		'Nicht veröffentlicht, daher kann es im Portal niemand öffnen.'
	);
});

/** A draft document in a category of its own, written directly, removed by the caller. */
async function seededDocument() {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const tag = randomUUID().slice(0, 8);
	const categoryId = await createCategory(db, { slug: `shell-${tag}`, position: 98 });
	await setCategoryTranslation(db, categoryId, 'de', { name: `Shell ${tag}` });
	const otherId = await createCategory(db, { slug: `shell-other-${tag}`, position: 99 });
	await setCategoryTranslation(db, otherId, 'de', { name: `Andere ${tag}` });
	const id = await insertDocument(db, { slug: `shell-${tag}`, categoryId, tier: 'public' });
	await setDocumentTranslation(db, id, 'de', { title: `Bericht ${tag}`, summary: null });
	return {
		db,
		id,
		tag,
		categoryId,
		otherId,
		async close() {
			try {
				await db.delete(document).where(eq(document.id, id));
				await db
					.delete(documentCategory)
					.where(inArray(documentCategory.id, [categoryId, otherId]));
			} finally {
				await close();
			}
		}
	};
}

test.describe('document editor on the shell', () => {
	test('one save writes the settings and both languages', async ({ page }) => {
		const fx = await seededDocument();
		try {
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/documents/${fx.id}`);

			await page.getByTestId('translation-title-de').fill(`Prüfbericht ${fx.tag}`);
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-title-en').fill(`Audit report ${fx.tag}`);
			await page.getByTestId('translation-summary-en').fill('Annual.');
			await page.getByTestId('document-tier-nda').click();
			await page.getByTestId('document-category').selectOption({ label: `Andere ${fx.tag}` });
			await expect(page.getByTestId('save-bar-changes')).toContainText('5 ungespeicherte');
			await submitAndWait(page, 'save-bar-save', '?/save');

			const [row] = await fx.db.select().from(document).where(eq(document.id, fx.id));
			expect(row).toMatchObject({ tier: 'nda', categoryId: fx.otherId });
			const events = await fx.db
				.select({ action: auditEvent.action })
				.from(auditEvent)
				.where(eq(auditEvent.subjectId, fx.id));
			expect(events.map((event) => event.action).sort()).toEqual([
				'document.translation.updated',
				'document.updated'
			]);
			await gotoAdmin(page, `/de/admin/documents/${fx.id}`);
			await page.getByTestId('locale-tab-en').click();
			await expect(page.getByTestId('translation-summary-en')).toHaveValue('Annual.');
		} finally {
			await fx.close();
		}
	});

	// The English text is the second step; a title past its bound is refused,
	// and the tier the first step already wrote rolls back with it.
	test('a refused save writes nothing', async ({ page }) => {
		const fx = await seededDocument();
		try {
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/documents/${fx.id}`);

			await page.getByTestId('document-tier-request').click();
			await page.getByTestId('locale-tab-en').click();
			const title = page.getByTestId('translation-title-en');
			await title.evaluate((field) => field.removeAttribute('maxlength'));
			await title.fill('x'.repeat(20_001));
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByText('Höchstens 20.000 Zeichen.')).toBeVisible();

			const [row] = await fx.db.select().from(document).where(eq(document.id, fx.id));
			expect(row!.tier).toBe('public');
		} finally {
			await fx.close();
		}
	});

	test('the rail says what each state means, and files wait for unsaved changes', async ({
		page
	}) => {
		const fx = await seededDocument();
		try {
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/documents/${fx.id}`);
			const sentence = page.getByTestId('publish-sentence');
			await expect(sentence).toHaveText(
				'Entwurf: im Portal nicht zu sehen. Veröffentlicht steht es unter Dokumente in seiner Kategorie.'
			);
			await expect(page.getByTestId('file-upload-note-de')).toHaveText(
				'Hochladen speichert die Datei sofort, nicht erst mit „Speichern“.'
			);

			// Unsaved changes: neither the publish nor a file action can go, and
			// leaving asks first.
			await page.getByTestId('translation-title-de').fill('Geändert');
			await expect(page.getByTestId('publish-toggle')).toBeDisabled();
			await expect(page.getByTestId('file-upload-de')).toBeDisabled();
			let asked = 0;
			page.once('dialog', (dialog) => {
				asked++;
				void dialog.dismiss();
			});
			await page
				.getByRole('navigation', { name: 'Verwaltung' })
				.getByRole('link', { name: 'Dokumente', exact: true })
				.click();
			await expect.poll(() => asked).toBe(1);
			await page.getByTestId('save-bar-discard').click();

			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(sentence).toContainText('Im Portal unter Dokumente.');
			await expect(page.getByTestId('save-bar-save')).toBeHidden();
			await page.getByTestId('translation-title-de').fill(`Bericht ${fx.tag} neu`);
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern, live im Portal');
			await page.getByTestId('save-bar-discard').click();
			await expect(page.getByTestId('file-upload-note-de')).toContainText('zum Herunterladen an');
		} finally {
			await fx.close();
		}
	});
});
