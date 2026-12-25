import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb } from '../../src/lib/server/db';
import {
	accessGroup,
	auditEvent,
	document,
	documentCategory,
	documentFile,
	documentGroup,
	documentTranslation
} from '../../src/lib/server/db/schema';
import { createGroup } from '../../src/lib/server/access/groups';
import {
	createCategory,
	createDocument as insertDocument,
	setCategoryTranslation,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import { gotoAdmin, signInAsAdmin, submitAndWait, openConfirm, uploadFile } from '../helpers/admin';
import { editDuringSave, saveKeepingForm } from '../helpers/editor';
import { blankPdf } from '../helpers/pdf';
import { BY } from '../setup/fixtures';

const suffix = Date.now().toString(36);

async function createDocument(page: Page, slug: string, tier?: string): Promise<void> {
	await gotoAdmin(page, '/de/admin/documents/categories?new');
	await page.getByTestId('category-name-de').fill(`Kategorie ${slug}`);
	await page.getByTestId('category-name-en').fill(`Category ${slug}`);
	await page.getByTestId('category-create').click();
	await expect(page.getByTestId(`category-row-kategorie-${slug}`)).toBeVisible();

	await gotoAdmin(page, '/de/admin/documents/new');
	await page.getByTestId('document-title').fill(slug);
	await page.getByTestId('document-category').selectOption({ label: `Kategorie ${slug}` });
	if (tier) await page.getByTestId(`document-tier-${tier}`).click();
	await page.getByTestId('save-bar-save').click();

	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);
}

test('a category is refused without a name in the default locale', async ({ page }) => {
	await signInAsAdmin(page);
	const slug = `unnamed-${suffix}`;

	await gotoAdmin(page, '/de/admin/documents/categories?new');
	await page.getByTestId('category-name-en').fill('Reports');
	await submitAndWait(page, 'category-create', '?/create');
	await expect(page.getByTestId('error-category-name')).toBeVisible();

	await page.getByTestId('category-name-de').fill(slug);
	await submitAndWait(page, 'category-create', '?/create');
	await expect(page.getByTestId(`category-row-${slug}`)).toContainText(slug);

	await page.getByTestId(`category-row-${slug}`).getByRole('link').click();
	await page.getByTestId('category-name-de').fill('');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('error-category-name')).toBeVisible();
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
	await expect(page.getByTestId('document-tier-request')).toHaveText('Auf Anfrage');
	await page.getByTestId('save-bar-save').click();

	await expect(page).toHaveURL(/\/admin\/documents\/[0-9a-f-]{36}$/);

	await page.getByTestId('translation-title-de').fill('ISO 27001 Zertifikat');
	// The save moves `updated_at`: a publish sent before the page shows it is refused as stale.
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('translation-title-de')).toHaveValue('ISO 27001 Zertifikat');

	await submitAndWait(page, 'publish-toggle', '?/setPublished');
	await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht');
	await expect(page.getByTestId('document-tier-public')).toHaveText('Öffentlich');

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

	await expect(page.getByTestId('locale-tab-de')).toContainText('Deutsch');
	await expect(page.getByTestId('locale-tab-en')).toContainText('English');
	await page.getByTestId('locale-tab-en').click();
	await expect(page.getByTestId('translation-title-en')).toBeVisible();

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

	const message = await openConfirm(page, 'delete');
	expect(message).toContain('mit allen Übersetzungen und Dateien löschen?');
	expect(message).toContain(slug);
	await expect(page).toHaveURL(new RegExp(`${path}$`));

	await page.getByTestId('delete-confirm').click();
	await expect(page).toHaveURL(/\/de\/admin\/documents$/);
});

test('a published document can only be taken down, and only then deleted', async ({ page }) => {
	const slug = `ladder-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug);

	await submitAndWait(page, 'publish-toggle', '?/setPublished');
	await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht');

	await expect(page.getByTestId('publish-toggle')).toHaveText('Zurückziehen');
	await expect(page.getByTestId('publish-note')).toContainText('Keine aktive Freigabe umfasst es.');
	await expect(page.getByTestId('document-delete-blocked')).toBeVisible();
	await expect(page.getByTestId('delete')).toHaveCount(0);

	const forced = await page.request.post(`${page.url().split('?')[0]}?/remove`, {
		form: {},
		headers: { origin: new URL(page.url()).origin }
	});
	expect(forced.status()).toBe(409);

	await submitAndWait(page, 'publish-toggle', '?/setPublished');
	await expect(page.getByTestId('editor-state')).toHaveText('Zurückgezogen');
	await expect(page.getByTestId('publish-sentence')).toContainText(
		'Zurückgezogen: im Portal nicht zu sehen'
	);
	await expect(page.getByTestId('delete')).toBeVisible();
	await expect(page.getByTestId('publish-toggle')).toHaveText('Veröffentlichen');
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

	await expect(page.locator('[data-variant="primary"]').filter({ visible: true })).toHaveCount(1);
});

test('a public-tier document names itself public rather than showing an empty scope', async ({
	page
}) => {
	// Created gated, so that selecting `public` below is a change.
	const slug = `public-${randomUUID().slice(0, 8)}`;
	await signInAsAdmin(page);
	await createDocument(page, slug, 'request');

	await page.getByTestId('document-tier-public').click();
	await submitAndWait(page, 'save-bar-save', '?/save');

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

	await submitAndWait(page, 'publish-toggle', '?/setPublished');

	// The badge first, so the caveat's absence is read after the publish landed.
	await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht');
	await expect(page.getByTestId('document-visibility')).not.toContainText(
		'Nicht veröffentlicht, daher kann es im Portal niemand öffnen.'
	);
});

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
	test('an uploaded file shows its first page, to signed-in staff only', async ({
		page,
		request
	}) => {
		const fx = await seededDocument();
		try {
			const pdf = await PDFDocument.create();
			const font = await pdf.embedFont(StandardFonts.Helvetica);
			const sheet = pdf.addPage([595, 842]);
			sheet.drawText('Informationssicherheit', { x: 56, y: 740, size: 30, font });
			for (let line = 0; line < 24; line++) {
				sheet.drawText('Zugriffe werden protokolliert und regelmäßig geprüft.', {
					x: 56,
					y: 680 - line * 22,
					size: 12,
					font
				});
			}

			await page.setViewportSize({ width: 390, height: 844 });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/documents/${fx.id}`);
			await uploadFile(page, 'de', {
				name: 'richtlinie.pdf',
				buffer: Buffer.from(await pdf.save())
			});

			const [file] = await fx.db
				.select({ id: documentFile.id })
				.from(documentFile)
				.where(eq(documentFile.documentId, fx.id));
			const link = page.getByTestId(`file-thumbnail-${file!.id}`);
			await expect(link).toHaveAccessibleName('Vorschau von richtlinie.pdf');
			await expect
				.poll(() => link.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
				.toBe(480);
			if (process.env.THUMBNAIL_SHOT) {
				await page.screenshot({ path: process.env.THUMBNAIL_SHOT, fullPage: true });
			}

			const path = (await link.getAttribute('href'))!;
			const signedIn = await page.request.get(path);
			expect(signedIn.headers()['content-type']).toBe('image/webp');
			expect(signedIn.headers()['cache-control']).toBe('no-store');
			expect((await request.get(path)).status()).toBe(403);
		} finally {
			await fx.close();
		}
	});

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

	/** In both languages and one group, and opened from the list by its link. */
	async function openFull(page: Page, fx: Awaited<ReturnType<typeof seededDocument>>) {
		await setDocumentTranslation(fx.db, fx.id, 'de', { title: 'Eins', summary: 'Kurz.' });
		await setDocumentTranslation(fx.db, fx.id, 'en', { title: 'One', summary: 'Short.' });
		const groups: string[] = [];
		for (const n of [1, 2]) {
			groups.push(await createGroup(fx.db, { slug: `shell-${fx.tag}-${n}`, position: 0 }, BY));
		}
		await fx.db.insert(documentGroup).values({ documentId: fx.id, groupId: groups[0]! });
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/documents');
		await page.getByTestId(`document-${fx.id}`).getByRole('link').click();
		await expect(page.getByTestId('translation-title-de')).toHaveValue('Eins');

		const stored = async () => {
			const texts = await fx.db
				.select()
				.from(documentTranslation)
				.where(eq(documentTranslation.documentId, fx.id));
			const members = await fx.db
				.select()
				.from(documentGroup)
				.where(eq(documentGroup.documentId, fx.id));
			const [row] = await fx.db.select().from(document).where(eq(document.id, fx.id));
			return {
				tier: row!.tier,
				categoryId: row!.categoryId,
				groups: members.map((member) => groups.indexOf(member.groupId) + 1).sort(),
				...Object.fromEntries(texts.map((text) => [text.locale, [text.title, text.summary]]))
			};
		};
		return {
			stored,
			group: (n: number) => page.getByTestId(`document-group-shell-${fx.tag}-${n}`),
			deleteGroups: () => fx.db.delete(accessGroup).where(inArray(accessGroup.id, groups))
		};
	}

	test('an upload that gets no answer keeps the editor and what was typed meanwhile', async ({
		page
	}) => {
		const fx = await seededDocument();
		const { deleteGroups } = await openFull(page, fx);
		try {
			let fail = () => {};
			const failed = new Promise<void>((resolve) => (fail = resolve));
			await page.route('**/*?/uploadFile', async (route) => {
				await failed;
				await route.fulfill({
					status: 502,
					contentType: 'text/html',
					body: '<h1>Bad gateway</h1>'
				});
			});
			await page.getByTestId('file-input-de').setInputFiles({
				name: 'eins.pdf',
				mimeType: 'application/pdf',
				buffer: Buffer.from(await blankPdf())
			});
			await page.getByTestId('file-upload-de').click();
			const summary = page.getByTestId('translation-summary-de');
			await summary.fill('Während des Hochladens');
			fail();

			await expect(page.getByTestId('file-refused')).toContainText('nicht bestätigt');
			await expect(summary).toHaveValue('Während des Hochladens');
			await expect(page.getByTestId('save-bar')).toBeVisible();

			await page.getByTestId('save-bar-discard').click();
			await page.unroute('**/*?/uploadFile');
			await page.route('**/*?/uploadFile', (route) =>
				route.fulfill({ status: 413, contentType: 'text/plain', body: 'Payload too large' })
			);
			await page.getByTestId('file-input-de').setInputFiles({
				name: 'eins.pdf',
				mimeType: 'application/pdf',
				buffer: Buffer.from(await blankPdf())
			});
			await page.getByTestId('file-upload-de').click();
			await expect(page.getByTestId('file-refused')).toContainText('Eine so große Datei');
		} finally {
			await deleteGroups();
			await fx.close();
		}
	});

	test('saves one after the other keep every field, and a file is uploaded between them', async ({
		page
	}) => {
		const fx = await seededDocument();
		const { stored, group, deleteGroups } = await openFull(page, fx);
		try {
			await page.getByTestId('document-tier-request').click();
			await saveKeepingForm(page);
			await page.getByTestId('translation-summary-de').fill('Länger.');
			await saveKeepingForm(page);
			await group(2).check();
			await saveKeepingForm(page);

			await uploadFile(page, 'de', { name: 'eins.pdf', buffer: Buffer.from(await blankPdf()) });
			await expect(page.getByTestId('document-files-de')).toContainText('eins.pdf');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			// One only chosen is no change to save, and a save neither sends nor forgets it.
			await page.getByTestId('file-input-en').setInputFiles({
				name: 'two.pdf',
				mimeType: 'application/pdf',
				buffer: Buffer.from(await blankPdf())
			});
			await expect(page.getByTestId('save-bar')).toHaveCount(0);

			await page.getByTestId('document-category').selectOption({ label: `Andere ${fx.tag}` });
			await saveKeepingForm(page);
			await group(1).uncheck();
			await saveKeepingForm(page);

			expect(await stored()).toEqual({
				tier: 'request',
				categoryId: fx.otherId,
				groups: [2],
				de: ['Eins', 'Länger.'],
				en: ['One', 'Short.']
			});
			const files = () =>
				fx.db
					.select({ filename: documentFile.filename })
					.from(documentFile)
					.where(eq(documentFile.documentId, fx.id))
					.orderBy(documentFile.filename);
			expect(await files()).toEqual([{ filename: 'eins.pdf' }]);
			await submitAndWait(page, 'file-upload-en', '?/uploadFile');
			expect(await files()).toEqual([{ filename: 'eins.pdf' }, { filename: 'two.pdf' }]);
		} finally {
			await deleteGroups();
			await fx.close();
		}
	});

	test('what is edited while a save runs stays, and is not taken for saved', async ({ page }) => {
		const fx = await seededDocument();
		const { stored, group, deleteGroups } = await openFull(page, fx);
		try {
			const title = page.getByTestId('translation-title-de');
			const groups = 'Dokumentgruppen';

			await title.fill('Zwei');
			await editDuringSave(
				page,
				() => page.getByTestId('translation-summary-de').fill('Neu.'),
				'Kurzbeschreibung (Deutsch)'
			);
			await editDuringSave(page, () => title.fill('Drei'), 'Titel (Deutsch)');
			await editDuringSave(page, () => group(2).check(), groups);
			expect((await stored()).groups).toEqual([1]);
			await editDuringSave(page, () => group(1).uncheck(), groups);
			expect((await stored()).groups).toEqual([1, 2]);
			await editDuringSave(
				page,
				() => page.getByTestId('document-tier-nda').click(),
				'Zugangsstufe'
			);
			await editDuringSave(
				page,
				() => page.getByTestId('document-category').selectOption({ label: `Andere ${fx.tag}` }),
				'Kategorie'
			);
			await saveKeepingForm(page);

			expect(await stored()).toEqual({
				tier: 'nda',
				categoryId: fx.otherId,
				groups: [2],
				de: ['Drei', 'Neu.'],
				en: ['One', 'Short.']
			});
		} finally {
			await deleteGroups();
			await fx.close();
		}
	});

	test('the save button says “live” once the save would put the document on the portal', async ({
		page
	}) => {
		const fx = await seededDocument();
		try {
			await fx.db.delete(documentTranslation).where(eq(documentTranslation.documentId, fx.id));
			await updateDocument(fx.db, fx.id, { status: 'published' });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/documents/${fx.id}`);
			await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht, nicht gezeigt');

			await page.getByTestId('document-tier-nda').click();
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern');
			await page.getByTestId('translation-title-de').fill('Titel');
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern, live im Portal');
		} finally {
			await fx.close();
		}
	});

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

	test('a category offers to remove a name in any language but the default', async ({ page }) => {
		const fx = await seededDocument();
		try {
			await setCategoryTranslation(fx.db, fx.otherId, 'en', { name: `Other ${fx.tag}` });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/documents/categories/${fx.otherId}`);

			await expect(page.getByTestId('category-name-de')).toHaveValue(`Andere ${fx.tag}`);
			await expect(page.getByTestId('remove-translation-de')).toHaveCount(0);
			await page.getByTestId('locale-tab-en').click();
			await openConfirm(page, 'remove-translation-en');
			await submitAndWait(page, 'remove-translation-en-confirm', '?/removeTranslation');
			await expect(page.getByTestId('locale-tab-en')).toContainText('leer');
			await expect(page.getByTestId('category-name-en')).toHaveValue('');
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
