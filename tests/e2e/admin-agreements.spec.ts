import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Page } from '@playwright/test';
import { and, eq } from 'drizzle-orm';
import { createDb } from '../../src/lib/server/db';
import { ndaTemplateBody } from '../../src/lib/server/db/schema';
import { expect, test } from './fixtures';
import {
	createVersion,
	draftVersion,
	fillBody,
	gotoAdmin,
	importBody,
	publishVersion,
	signInAsAdmin,
	submitAndWait,
	openConfirm
} from '../helpers/admin';
import { docxWith } from '../helpers/docx';
import { editDuringSave, holdPost, saveKeepingForm } from '../helpers/editor';
import { awaitHydration } from '../helpers/hydration';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const importDocx = (page: Page, locale: string, paragraphs: Parameters<typeof docxWith>[0]) =>
	importBody(page, locale, {
		name: 'nda.docx',
		mimeType: DOCX,
		buffer: Buffer.from(docxWith(paragraphs))
	});

/** Types at the end of a text, and waits until the form's field has it. */
async function typeText(page: Page, locale: string, text: string) {
	await page.getByTestId(`body-${locale}-editor`).locator('.ProseMirror').click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(text);
	await expect(page.getByTestId(`body-${locale}`)).toHaveValue(
		new RegExp(`${text.trim().replace(/\./g, '\\.')}$`)
	);
}

/** Saves the same text in every language and opens the page anew, so that the editors hold it. */
async function saveBodies(page: Page, text: string) {
	for (const locale of ['de', 'en']) await fillBody(page, locale, text);
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
	await gotoAdmin(page, page.url().replace(/\?.*$/, ''));
}

async function openFromAgreement(page: Page, versionUrl: string) {
	await gotoAdmin(page, versionUrl.replace(/\/versions\/[0-9a-f-]{36}$/, ''));
	await page.getByTestId('version-1').click();
	await expect(page.getByTestId('body-de-editor').locator('.ProseMirror')).toBeVisible();
}

async function copyVersion(page: Page, expected: number) {
	await openConfirm(page, 'version-copy');
	await submitAndWait(page, 'version-copy-confirm', '?/createVersion');
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText(`Fassung ${expected}`);
}

async function editorChunks(): Promise<Set<string>> {
	const chunks = 'build/client/_app/immutable/chunks';
	const names = (await readdir(chunks)).filter((name) => name.endsWith('.js'));
	const sources = await Promise.all(names.map((name) => readFile(join(chunks, name), 'utf8')));
	return new Set(names.filter((_, index) => sources[index]!.includes('ProseMirror-widget')));
}

/** Opens a version whose text editor waits until the returned function is called. */
async function holdEditor(page: Page, url: string): Promise<() => void> {
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	let holding = 0;
	const editor = await editorChunks();
	await page.route(
		(requested) => editor.has(basename(requested.pathname)),
		async (route) => {
			holding += 1;
			await held;
			await route.continue();
		}
	);
	await gotoAdmin(page, url);
	await expect.poll(() => holding).toBeGreaterThan(0);
	return release;
}

test('an operator creates an agreement in the editor and names it in both locales', async ({
	page
}) => {
	await signInAsAdmin(page);

	const stamp = Date.now();
	await gotoAdmin(page, '/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`Gegenseitige Geheimhaltung ${stamp}`);
	await expect(page.getByTestId('save-bar-save')).toHaveText('Anlegen');
	await submitAndWait(page, 'save-bar-save', '/admin/agreements/new');

	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);
	await awaitHydration(page);
	await expect(page.getByTestId('agreement-name-de')).toHaveValue(
		`Gegenseitige Geheimhaltung ${stamp}`
	);
	await expect(page.getByTestId('agreement-identifier')).toHaveText(
		`gegenseitige-geheimhaltung-${stamp}`
	);

	await page.getByTestId('locale-tab-en').click();
	await page.getByTestId('agreement-name-en').fill('Mutual NDA');
	await expect(page.getByTestId('save-bar-changes')).toContainText('Name (English)');
	await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);

	await gotoAdmin(page, page.url());
	await expect(page.getByTestId('agreement-name-en')).toHaveValue('Mutual NDA');

	await gotoAdmin(page, '/admin/agreements');
	await expect(page.getByText(`Gegenseitige Geheimhaltung ${stamp}`)).toBeVisible();
});

test('a description without its name is refused under the name, and nothing is saved', async ({
	page
}) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`nameless-${Date.now()}`);
	await submitAndWait(page, 'save-bar-save', '/admin/agreements/new');
	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);
	await awaitHydration(page);
	const url = page.url();

	await page.getByTestId('agreement-name-de').fill('Geheimhaltung');
	await page.getByTestId('locale-tab-en').click();
	await page.getByTestId('agreement-description-en').fill('Both parties keep it secret.');
	await submitAndWait(page, 'save-bar-save', '?/save');

	await expect(page.getByTestId('agreement-name-error-en')).toBeVisible();
	page.once('dialog', (dialog) => dialog.accept());
	await gotoAdmin(page, url);
	await expect(page.getByTestId('agreement-name-de')).toHaveValue(/^nameless-/);
});

test('a new agreement says nobody can agree yet, has no versions, and is not deletable', async ({
	page
}) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`draft-${Date.now()}`);
	await submitAndWait(page, 'save-bar-save', '/admin/agreements/new');
	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);

	await expect(page.getByTestId('agreement-state-sentence')).toHaveText(
		'Keine Fassung in Kraft, daher kann niemand zustimmen.'
	);
	await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');
	await expect(page.getByTestId('agreement-versions-empty')).toBeVisible();
	await expect(page.getByTestId('agreement-not-deleted')).toBeVisible();
});

test('a new version is started from the rail only once confirmed', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`confirm-${Date.now()}`);
	await submitAndWait(page, 'save-bar-save', '/admin/agreements/new');
	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);
	await awaitHydration(page);
	const agreement = page.url();

	expect(await openConfirm(page, 'agreement-new-version')).toContain(
		'Fassung 1 als leeren Entwurf anlegen?'
	);
	await gotoAdmin(page, agreement);
	await expect(page.getByTestId('agreement-versions-empty')).toBeVisible();

	await page.getByTestId('agreement-name-de').fill('Geändert');
	await expect(page.getByTestId('agreement-new-version')).toBeDisabled();
	await page.getByTestId('save-bar-discard').click();
	await expect(page.getByTestId('agreement-new-version')).toBeEnabled();

	await createVersion(page);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');
	await expect(page.getByTestId('body-de-editor').locator('.ProseMirror')).toBeVisible();
	await expect(page.locator('#admin-nav')).toBeVisible();
	await gotoAdmin(page, agreement);
	await expect(page.getByTestId('version-1')).toBeVisible();
});

test("a version's breadcrumb leads back through its agreement", async ({ page }) => {
	const url = await draftVersion(page);
	const agreement = url.replace(/\/versions\/[0-9a-f-]{36}$/, '');

	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Fassung 1');
	await expect(page).toHaveTitle(/^Fassung 1 – draft-.+ – Vereinbarungen – /);
	await page.getByTestId('admin-breadcrumb-parent').getByRole('link').click();
	await expect(page).toHaveURL(agreement);
});

test('the preview follows the text as it is typed, and names what the save would refuse', async ({
	page
}) => {
	await draftVersion(page);
	await expect(page.getByTestId('preview-de')).toContainText('Noch kein Text.');

	await fillBody(page, 'de', '# Vertrag\n\nText mit **fett**.');
	await expect(page.getByTestId('preview-de').getByText('fett')).toBeVisible();
	await expect(page.getByTestId('save-bar')).toBeVisible();

	await fillBody(page, 'de', '<script>alert(1)</script>');
	await expect(page.getByTestId('preview-refused-de')).toContainText('HTML');

	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('body-not-in-subset')).toHaveText(
		'Der Text auf Deutsch enthält, was Vereinbarungen nicht darstellen können: HTML. Entfernen Sie es vor dem Speichern.'
	);
});

test('publishing waits for a saved text in every language, and says which is missing', async ({
	page
}) => {
	const url = await draftVersion(page);

	await fillBody(page, 'de', '# Nur Deutsch');
	await expect(page.getByTestId('version-publish')).toBeDisabled();
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);

	await expect(page.getByTestId('version-publish')).toBeDisabled();
	await expect(page.getByTestId('version-incomplete')).toHaveText(
		'Zum Veröffentlichen fehlt noch der gespeicherte Text auf Englisch.'
	);

	// Never a negated matcher: a missing element satisfies it.
	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');
});

test('a published version is read-only, and offers no second publish', async ({ page }) => {
	const url = await draftVersion(page);

	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '# Agreement');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('version-publish')).toBeEnabled();

	const question = await openConfirm(page, 'version-publish');
	expect(question).toContain('Fassung 1 veröffentlichen?');
	expect(question).toContain('Veröffentlichen setzt diese Fassung in Kraft');
	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');

	await publishVersion(page);

	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('In Kraft');
	await expect(page.getByTestId('version-sentence')).toContainText('Für Änderungen legen Sie');
	await expect(page.getByTestId('preview-de')).toContainText('Vertrag');
	await expect(page.getByTestId('body-de-editor')).toHaveCount(0);
	await expect(page.getByTestId('import-file-de')).toHaveCount(0);
	await expect(page.getByTestId('version-publish')).toHaveCount(0);

	await gotoAdmin(page, url.replace(/\/versions\/[0-9a-f-]{36}$/, ''));
	await expect(page.getByTestId('agreement-state-sentence')).toContainText(
		'Fassung 1 ist in Kraft'
	);
	await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht');
	await page.getByTestId('agreement-description-de').fill('Neu');
	await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern');
});

test('a publish from a page opened before another save is refused as stale', async ({ page }) => {
	const url = await draftVersion(page);
	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '# Agreement');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('version-publish')).toBeEnabled();

	const other = await page.context().newPage();
	await other.goto(url);
	await awaitHydration(other);
	await fillBody(other, 'en', '# Agreement\n\nChanged elsewhere.');
	await submitAndWait(other, 'save-bar-save', '?/save');
	await expect(other.getByTestId('save-bar')).toHaveCount(0);
	await other.close();

	await openConfirm(page, 'version-publish');
	await submitAndWait(page, 'version-publish-confirm', '?/publish');
	await expect(page.getByTestId('stale-edit')).toBeVisible();
	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');
});

test('an invalid body in one locale does not persist a valid body written to another', async ({
	page
}) => {
	await draftVersion(page);

	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '<script>alert(1)</script>');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('body-not-in-subset')).toContainText('Englisch');

	page.once('dialog', (dialog) => dialog.accept());
	await gotoAdmin(page, page.url());
	await expect(page.getByTestId('body-de')).toHaveValue('');
	await expect(page.getByTestId('body-en')).toHaveValue('');
});

test('imports a docx into a draft body without saving it, and previews it', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));

	const imported = page.waitForResponse(
		(response) => response.request().method() === 'POST' && response.url().includes('?/import')
	);
	await importBody(page, 'de', {
		name: 'nda.docx',
		mimeType: DOCX,
		buffer: Buffer.from(
			docxWith([
				{ text: 'Vertraulichkeitsvereinbarung', heading: true },
				{ text: '1. Definitionen.' }
			])
		)
	});

	await imported;

	await expect(page.getByTestId('body-de')).toHaveValue(/Vertraulichkeitsvereinbarung/);
	await expect(page.getByTestId('preview-de')).toContainText('Vertraulichkeitsvereinbarung');
	await expect(page.getByTestId('save-bar')).toBeVisible();

	page.once('dialog', (dialog) => dialog.accept());
	await page.reload();
	await awaitHydration(page);
	await expect(page.getByTestId('body-de')).not.toHaveValue(/Vertraulichkeitsvereinbarung/);
});

test('discarding an import leaves the saved text, and nothing unsaved', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));
	for (const locale of ['de', 'en']) await fillBody(page, locale, `Gespeichert ${locale}.`);
	await submitAndWait(page, 'save-bar-save', '?/save');

	await importDocx(page, 'de', [{ text: 'Importierter Text.' }]);
	await expect(page.getByTestId('body-de')).toHaveValue(/Importierter Text/);
	await expect(page.getByTestId('save-bar')).toBeVisible();

	await page.getByTestId('save-bar-discard').click();
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
	await expect(page.getByTestId('body-de-editor').locator('.ProseMirror')).toHaveText(
		'Gespeichert de.'
	);
	await expect(page.getByTestId('body-de')).toHaveValue('Gespeichert de.');
	await expect(page.getByTestId('preview-de')).toContainText('Gespeichert de.');
	await expect(page.getByTestId('version-publish')).toBeEnabled();

	await importDocx(page, 'de', [{ text: 'Importierter Text.' }]);
	await expect(page.getByTestId('body-de')).toHaveValue(/Importierter Text/);
	await expect(page.getByTestId('save-bar')).toBeVisible();
});

test('imports arriving while the editor is still starting leave one editor', async ({ page }) => {
	const url = await draftVersion(page);

	const release = await holdEditor(page, url);

	for (const text of ['Erster Import.', 'Zweiter Import.']) {
		await importDocx(page, 'de', [{ text }]);
		await expect(page.getByTestId('body-de')).toHaveValue(new RegExp(text));
	}
	release();

	const surface = page.getByTestId('body-de-editor').locator('.ProseMirror');
	await expect(surface.first()).toBeVisible();
	await page.waitForTimeout(600);
	await expect(surface).toHaveCount(1);
	await expect(surface).toHaveText('Zweiter Import.');
	await expect(page.getByTestId('body-de')).toHaveValue(/Zweiter Import/);
});

test('after a save, clearing a text is a change and restoring it is none', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));
	for (const locale of ['de', 'en']) await fillBody(page, locale, `Gespeichert ${locale}.`);
	await submitAndWait(page, 'save-bar-save', '?/save');
	await gotoAdmin(page, page.url().replace(/\?.*$/, ''));

	const surface = page.getByTestId('body-de-editor').locator('.ProseMirror');
	const publish = page.getByTestId('version-publish');
	await surface.click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' Mehr.');
	await expect(page.getByTestId('body-de')).toHaveValue(/Mehr/);
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
	await expect(page.getByTestId('body-de')).toHaveValue(/^Gespeichert de\. Mehr\.\s*$/);
	await expect(publish).toBeEnabled();

	await surface.click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type('x');
	await expect(page.getByTestId('save-bar')).toBeVisible();
	await expect(publish).toBeDisabled();
	await page.keyboard.press('Backspace');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
	await expect(publish).toBeEnabled();

	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('Delete');
	await expect(surface).toHaveText('');
	await expect(page.getByTestId('save-bar')).toBeVisible();
	await expect(publish).toBeDisabled();
});

test('a loaded text changed and put back leaves nothing to save', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));
	for (const locale of ['de', 'en']) await fillBody(page, locale, `* ${locale}`);
	await submitAndWait(page, 'save-bar-save', '?/save');
	await gotoAdmin(page, page.url().replace(/\?.*$/, ''));

	await page.getByTestId('body-de-editor').locator('.ProseMirror').click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type('x');
	await expect(page.getByTestId('save-bar')).toBeVisible();
	await page.keyboard.press('Backspace');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
});

test('an editor that could not be built is built again by the next import', async ({ page }) => {
	const url = await draftVersion(page);
	await page.addInitScript(() => {
		let failed = 0;
		const observe = MutationObserver.prototype.observe;
		MutationObserver.prototype.observe = function (target, options) {
			// One failure for each language's editor.
			if (target instanceof Element && target.classList.contains('ProseMirror') && failed < 2) {
				failed += 1;
				throw new Error('No editor this time');
			}
			return observe.call(this, target, options);
		};
	});
	await page.goto(url);
	await expect(page.getByTestId('body-de')).toBeVisible();

	await importDocx(page, 'de', [{ text: 'Importierter Text.' }]);
	const surface = page.getByTestId('body-de-editor').locator('.ProseMirror');
	await expect(surface).toHaveCount(1);
	await expect(surface).toHaveText('Importierter Text.');
	await expect(page.getByTestId('body-de')).toBeHidden();
	await expect(page.getByTestId('save-bar')).toBeVisible();
});

test.describe('an agreement version without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	async function draftWithoutScript(page: Page) {
		await signInAsAdmin(page);
		await page.goto('/de/admin/agreements/new');
		await page.getByTestId('agreement-name').fill(`noscript-${Date.now()}`);
		await page.getByTestId('save-bar-save').click();
		await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);
		await openConfirm(page, 'agreement-new-version');
		await page.getByTestId('agreement-new-version-confirm').click();
		await expect(page).toHaveURL(/\/versions\/[0-9a-f-]{36}$/);
		return page.url();
	}

	test('its text is written and saved in every language', async ({ page }) => {
		const url = await draftWithoutScript(page);
		for (const locale of ['de', 'en']) {
			const field = page.getByTestId(`body-${locale}`);
			await expect(field).toBeVisible({ timeout: 1000 });
			await field.fill(`Text ${locale}.`);
		}
		await page.getByTestId('save-bar-save').click();
		await page.goto(url);
		await expect(page.getByTestId('body-de')).toHaveValue('Text de.');
		await expect(page.getByTestId('body-en')).toHaveValue('Text en.');
	});

	test('an import lands in the field, unsaved, and publishing waits', async ({ page }) => {
		const url = await draftWithoutScript(page);
		for (const locale of ['de', 'en']) {
			await page.getByTestId(`body-${locale}`).fill(`Gespeichert ${locale}.`);
		}
		await page.getByTestId('save-bar-save').click();
		await page.goto(url);
		await expect(page.getByTestId('version-publish')).toBeVisible();

		await page.getByTestId('import-file-de').setInputFiles({
			name: 'nda.docx',
			mimeType: DOCX,
			buffer: Buffer.from(docxWith([{ text: 'Importierter Text.' }]))
		});
		await page.getByTestId('import-submit-de').click();
		await expect(page.getByTestId('body-de')).toHaveValue(/Importierter Text\./);
		await expect(page.getByTestId('preview-de')).toContainText('Importierter Text.');
		await expect(page.getByTestId('body-en')).toHaveValue('Gespeichert en.');
		await expect(page.getByTestId('version-publish')).toBeDisabled();

		await page.getByTestId('save-bar-save').click();
		await page.goto(url);
		await expect(page.getByTestId('body-de')).toHaveValue(/^Importierter Text\.$/);
	});
});

test('a refused import says why in words', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));
	await expect(page.getByTestId('import-file-de')).toBeAttached();
	await expect(page.getByTestId('import-submit-de')).toHaveCount(0);

	await page.getByTestId('import-file-de').setInputFiles({
		name: 'notes.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('plain text')
	});
	await expect(page.getByTestId('import-error')).toHaveText(
		'Importieren lassen sich nur PDF- und Word-Dateien (.docx).'
	);
});

test('saves what was typed in the editor, and previews it as it is typed', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));

	const typed = `Geheimhaltung ${Date.now()}`;
	await page.getByTestId('body-de-editor').click();
	await page.keyboard.type(typed);
	await expect(page.getByTestId('preview-de')).toContainText(typed);
	await expect(page.getByTestId('save-bar-changes')).toContainText('Text (Deutsch)');

	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
	await page.reload();
	await awaitHydration(page);

	await expect(page.getByTestId('preview-de')).toContainText(typed);
	await expect(page.getByTestId('save-bar')).toHaveCount(0);

	await page.getByTestId('locale-tab-en').click();
	await page.getByTestId('body-en-editor').click();
	await page.keyboard.type(typed);
	await expect(page.getByTestId('save-bar')).toBeVisible();
	await submitAndWait(page, 'save-bar-save', '?/save');
	await publishVersion(page);
});

test('emptying a saved text is refused on the text, in its own language', async ({ page }) => {
	const url = await draftVersion(page);
	await gotoAdmin(page, url);
	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '# Agreement');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await gotoAdmin(page, url);

	await fillBody(page, 'en', '');
	await page.getByTestId('locale-tab-de').click();
	await expect(page.getByTestId('preview-en')).toBeHidden();
	await submitAndWait(page, 'save-bar-save', '?/save');

	await expect(page.getByTestId('body-error-en')).toHaveText(
		'Eine gespeicherte Übersetzung lässt sich nicht durch Leeren entfernen. Geben Sie den Text wieder ein.'
	);
	await expect(page.getByTestId('save-bar')).toBeVisible();

	page.once('dialog', (dialog) => dialog.accept());
	await gotoAdmin(page, url);
	await page.getByTestId('locale-tab-en').click();
	await expect(page.getByTestId('preview-en')).toContainText('Agreement');
});

test('a draft’s text in one language is removed from its tab once confirmed', async ({ page }) => {
	const url = await draftVersion(page);
	await gotoAdmin(page, url);
	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '# Agreement');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await gotoAdmin(page, url);

	await page.getByTestId('locale-tab-en').click();
	expect(await openConfirm(page, 'remove-translation-en')).toBe(
		'Den Text dieser Fassung auf Englisch entfernen? Eine Fassung lässt sich nur mit einem Text in jeder Sprache veröffentlichen. Das lässt sich nicht rückgängig machen.'
	);
	await submitAndWait(page, 'remove-translation-en-confirm', '?/removeTranslation');

	await expect(page.getByTestId('locale-tab-en')).toContainText('leer');
	await expect(page.getByTestId('body-en')).toHaveValue('');
	await expect(page.getByTestId('body-en-editor').locator('.ProseMirror')).toHaveText('');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);

	await gotoAdmin(page, url);
	await expect(page.getByTestId('body-de')).toHaveValue('# Vertrag');
	await page.getByTestId('locale-tab-en').click();
	await expect(page.getByTestId('body-en')).toHaveValue('');
});

test('reports a node the server refuses, which the editor cannot show', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));

	await fillBody(page, 'de', '| a | b |\n| - | - |\n\n![x](https://example.test/x.png)');
	await expect(page.getByTestId('preview-refused-de')).toContainText('Bild');

	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('body-not-in-subset')).toContainText('Bild');
});

test('a published version can be retired from its page, once confirmed', async ({ page }) => {
	const url = await draftVersion(page);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');
	await expect(page.getByTestId('version-retire')).toHaveCount(0);

	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '# Agreement');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await publishVersion(page);

	await openConfirm(page, 'version-retire');
	await submitAndWait(page, 'version-retire-confirm', '?/retire');

	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('Außer Kraft');
	await expect(page.getByTestId('editor-state')).toHaveText('Außer Kraft');
	await expect(page.getByTestId('version-retire')).toHaveCount(0);

	await gotoAdmin(page, url.replace(/\/versions\/[0-9a-f-]{36}$/, ''));
	await expect(page.getByTestId('editor-state')).toHaveText('Keine Fassung in Kraft');
});

test('a new version starts from the text in force, or from the version it is made from', async ({
	page
}) => {
	const first = await draftVersion(page);
	const agreement = first.replace(/\/versions\/[0-9a-f-]{36}$/, '');
	await fillBody(page, 'de', '# Vertrag\n\nErste Fassung.');
	await fillBody(page, 'en', '# Agreement\n\nFirst version.');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await publishVersion(page);

	await gotoAdmin(page, agreement);
	const question = await openConfirm(page, 'agreement-new-version');
	await submitAndWait(page, 'agreement-new-version-confirm', '?/createVersion');
	expect(question).toContain('mit dem Text von Fassung 1');
	await expect(page).toHaveURL(/\/versions\/[0-9a-f-]{36}$/);
	await awaitHydration(page);
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Fassung 2');
	await expect(page.getByTestId('preview-de')).toContainText('Erste Fassung.');
	await expect(page.getByTestId('body-en')).toHaveValue(/First version\./);
	await expect(page.getByTestId('save-bar')).toHaveCount(0);

	await gotoAdmin(page, first);
	await copyVersion(page, 3);
	await expect(page.getByTestId('preview-de')).toContainText('Erste Fassung.');
});

test('publishing over a version says that who agreed must agree again, and the old one that nothing changes', async ({
	page
}) => {
	const again = 'Die Zustimmung zu einer früheren Fassung zählt dann nicht mehr';
	const first = await draftVersion(page);
	await saveBodies(page, 'Erste Fassung.');
	expect(await openConfirm(page, 'version-publish')).not.toContain(again);
	await submitAndWait(page, 'version-publish-confirm', '?/publish');
	await expect(page.getByTestId('version-status')).toHaveText('In Kraft');

	await copyVersion(page, 2);
	const question = await openConfirm(page, 'version-publish');
	expect(question).toContain('an die Stelle von Fassung 1');
	expect(question).toContain(again);
	await submitAndWait(page, 'version-publish-confirm', '?/publish');
	await expect(page.getByTestId('version-status')).toHaveText('In Kraft');

	await gotoAdmin(page, first);
	await expect(page.getByTestId('version-status')).toHaveText('Nicht in Kraft');
	await expect(
		page.getByText('Fassung 2 bleibt in Kraft, für Anfragende ändert sich nichts.')
	).toBeVisible();
});

test.describe('from one version to another and Back', () => {
	test('a published version shows the text that is in force', async ({ page }) => {
		await draftVersion(page);
		await saveBodies(page, 'Nur eins.');
		await publishVersion(page);

		await copyVersion(page, 2);
		await typeText(page, 'de', ' Und zwei.');
		await submitAndWait(page, 'save-bar-save', '?/save');
		await expect(page.getByTestId('save-bar')).toHaveCount(0);
		await typeText(page, 'de', ' Ungespeichert.');
		page.once('dialog', (dialog) => dialog.accept());
		await page.goBack();
		await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Fassung 1');
		await expect(page.getByTestId('preview-de').locator('p')).toHaveText('Nur eins.');
		await expect(page.getByTestId('version-copy')).toBeEnabled();
	});

	test('a draft keeps its own text, and a save writes only to it', async ({ page }) => {
		const first = await draftVersion(page);
		await saveBodies(page, 'Nur eins.');

		await copyVersion(page, 2);
		const second = page.url();
		await typeText(page, 'de', ' Und zwei.');
		await submitAndWait(page, 'save-bar-save', '?/save');
		await expect(page.getByTestId('save-bar')).toHaveCount(0);
		await page.goBack();
		await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Fassung 1');
		await expect(page.getByTestId('body-de')).toHaveValue('Nur eins.');
		await expect(page.getByTestId('version-publish')).toBeEnabled();
		await typeText(page, 'de', ' Mehr.');
		await saveKeepingForm(page);

		await gotoAdmin(page, first);
		await expect(page.getByTestId('body-de')).toHaveValue('Nur eins. Mehr.');
		await gotoAdmin(page, second);
		await expect(page.getByTestId('body-de')).toHaveValue('Nur eins. Und zwei.');
	});
});

test('without a complete version, a new one starts from the text published last', async ({
	page
}) => {
	const { db, close } = createDb(process.env.DATABASE_URL!);
	try {
		const url = await draftVersion(page);
		await saveBodies(page, 'Veröffentlicht.');
		await publishVersion(page);
		// As if English had just been added to `LOCALES`.
		await db
			.delete(ndaTemplateBody)
			.where(
				and(eq(ndaTemplateBody.versionId, url.split('/').pop()!), eq(ndaTemplateBody.locale, 'en'))
			);

		await gotoAdmin(page, url);
		await expect(page.getByTestId('version-sentence')).toContainText(
			'fehlt der Text auf Englisch. Bis eine vollständige Fassung veröffentlicht ist, kann niemand zustimmen. Legen Sie aus dieser eine neue Fassung an'
		);
		await gotoAdmin(page, url.replace(/\/versions\/[0-9a-f-]{36}$/, ''));
		expect(await openConfirm(page, 'agreement-new-version')).toContain(
			'mit dem Text von Fassung 1'
		);
		await submitAndWait(page, 'agreement-new-version-confirm', '?/createVersion');
		await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Fassung 2');
		await expect(page.getByTestId('body-de')).toHaveValue('Veröffentlicht.');
		await expect(page.getByTestId('body-en')).toHaveValue('');
	} finally {
		await close();
	}
});

test('a text typed while the version was published elsewhere is refused as fixed, and stays', async ({
	page
}) => {
	const url = await draftVersion(page);
	await saveBodies(page, 'Entwurf.');
	await typeText(page, 'de', ' Zu spät.');

	const other = await page.context().newPage();
	await gotoAdmin(other, url);
	await publishVersion(other);
	await other.close();

	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('body-published')).toHaveText(
		'Diese Fassung ist veröffentlicht, daher steht ihr Text fest. Für Änderungen legen Sie eine neue Fassung an.'
	);
	await expect(page.getByTestId('stale-edit')).toHaveCount(0);
	await expect(page.getByTestId('body-de')).toHaveValue('Entwurf. Zu spät.');
});

test('struck-out words of a Word file are named, beside what was removed', async ({ page }) => {
	await draftVersion(page);
	await importDocx(page, 'de', [{ text: 'Fünf Jahre.', strike: true }, { text: 'Zwei Jahre.' }]);
	await expect(page.getByTestId('import-dropped-de')).toHaveText(
		'Durchgestrichene Wörter wurden als normaler Text übernommen. Prüfen Sie sie vor dem Speichern.'
	);
	await expect(page.getByTestId('body-de')).toHaveValue('Fünf Jahre.\n\nZwei Jahre.');
	await page.getByTestId('save-bar-discard').click();
	await expect(page.getByTestId('import-dropped-de')).toHaveCount(0);
});

test('a second import keeps the notice of the first while its text is unsaved', async ({
	page
}) => {
	await draftVersion(page);
	await importDocx(page, 'de', [{ text: 'Fünf Jahre.', strike: true }]);
	await expect(page.getByTestId('import-dropped-de')).toBeVisible();
	await page.getByTestId('locale-tab-en').click();
	await importDocx(page, 'en', [{ text: 'Two years.' }]);
	await page.getByTestId('locale-tab-de').click();
	await expect(page.getByTestId('import-dropped-de')).toBeVisible();
	await expect(page.getByTestId('version-copy-hint')).toBeVisible();
});

test('the notice of an import goes once its text is saved or discarded', async ({ page }) => {
	await draftVersion(page);
	const struck = [{ text: 'Zwei Jahre.' }, { text: 'Fünf Jahre.', strike: true }];
	const notice = page.getByTestId('import-dropped-de');
	await importDocx(page, 'de', struck);
	await expect(notice).toBeVisible();
	await expect(page.getByTestId('preview-de')).toContainText('Zwei Jahre.');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(notice).toBeHidden();
	await expect(page.getByTestId('preview-de')).toContainText('Zwei Jahre.');

	await importDocx(page, 'de', [{ text: 'Drei Jahre.' }, ...struck]);
	await expect(notice).toBeVisible();
	await page.getByTestId('save-bar-discard').click();
	await expect(notice).toBeHidden();
	await expect(page.getByTestId('preview-de')).not.toContainText('Drei Jahre.');
});

test('what is typed while the version is published is not shown as its text', async ({ page }) => {
	await draftVersion(page);
	await saveBodies(page, 'Eins.');
	await openConfirm(page, 'version-publish');
	const release = await holdPost(page, '?/publish');
	await page.getByTestId('version-publish-confirm').click();
	await typeText(page, 'de', ' Zu spät.');
	await release();

	await expect(page.getByTestId('version-status')).toHaveText('In Kraft');
	await expect(page.getByTestId('preview-de').locator('p')).toHaveText(['Eins.']);
	await expect(page.getByTestId('version-copy')).toBeEnabled();
});

test('an empty line in the editor can be saved', async ({ page }) => {
	const url = await draftVersion(page);
	await typeText(page, 'de', 'Erstens.');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Zweitens.');
	await expect(page.getByTestId('body-de')).toHaveValue(/^Erstens\.\n\n\s*Zweitens\.$/);
	await saveKeepingForm(page);
	await gotoAdmin(page, url);
	await expect(page.getByTestId('preview-de').locator('p')).toHaveText(['Erstens.', 'Zweitens.']);
});

test('words typed right after the editor replaced the plain field are saved', async ({ page }) => {
	const url = await draftVersion(page);
	const release = await holdEditor(page, url);
	const field = page.getByTestId('body-de');
	await expect(field).toBeVisible();
	await field.fill('Im einfachen Feld.');
	release();

	const surface = page.getByTestId('body-de-editor').locator('.ProseMirror');
	await expect(surface).toHaveText('Im einfachen Feld.');
	await surface.click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type(' Letztes.');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await gotoAdmin(page, url);
	await expect(field).toHaveValue('Im einfachen Feld. Letztes.');
});

test.describe('what is typed in an agreement stays', () => {
	test('a version, saved twice without a reload', async ({ page }) => {
		const url = await draftVersion(page);
		await saveBodies(page, 'Eins.');
		await openFromAgreement(page, url);

		await typeText(page, 'de', ' Zwei.');
		await saveKeepingForm(page);
		await page.getByTestId('locale-tab-en').click();
		await typeText(page, 'en', ' Drei.');
		await saveKeepingForm(page);
		await page.getByTestId('locale-tab-de').click();
		await typeText(page, 'de', ' Vier.');
		await saveKeepingForm(page);
		await expect(page.getByTestId('version-publish')).toBeEnabled();

		await gotoAdmin(page, url);
		await expect(page.getByTestId('body-de')).toHaveValue('Eins. Zwei. Vier.');
		await expect(page.getByTestId('body-en')).toHaveValue('Eins. Drei.');
	});

	test('a version, edited while a save runs', async ({ page }) => {
		const url = await draftVersion(page);
		await saveBodies(page, 'Eins.');
		await openFromAgreement(page, url);

		await typeText(page, 'de', ' Zwei.');
		await editDuringSave(page, () => typeText(page, 'de', ' Drei.'), 'Text (Deutsch)');
		await expect(page.getByTestId('preview-de')).toContainText('Eins. Zwei. Drei.');
		await editDuringSave(
			page,
			async () => {
				await page.getByTestId('locale-tab-en').click();
				await typeText(page, 'en', ' Vier.');
			},
			'Text (English)'
		);
		await expect(page.getByTestId('version-publish')).toBeDisabled();
		await saveKeepingForm(page);

		await gotoAdmin(page, url);
		await expect(page.getByTestId('body-de')).toHaveValue('Eins. Zwei. Drei.');
		await expect(page.getByTestId('body-en')).toHaveValue('Eins. Vier.');
	});

	test('a version whose save or import gets no answer', async ({ page }) => {
		const url = await draftVersion(page);
		await saveBodies(page, 'Eins.');
		await typeText(page, 'de', ' Zwei.');

		await page.route(/\?\/(save|import)$/, (route) => route.abort('connectionfailed'));
		await page.getByTestId('save-bar-save').click();
		await expect(page.getByTestId('save-bar-unanswered')).toBeVisible();
		await page.getByTestId('import-file-de').setInputFiles({
			name: 'nda.docx',
			mimeType: DOCX,
			buffer: Buffer.from(docxWith([{ text: 'Importierter Text.' }]))
		});
		await expect(page.getByTestId('import-error')).toHaveText(
			'Der Import ist fehlgeschlagen, der Text im Editor ist unverändert. Versuchen Sie es bitte noch einmal.'
		);
		await expect(page.getByTestId('body-de')).toHaveValue('Eins. Zwei.');
		await expect(page.getByTestId('body-de-editor').locator('.ProseMirror')).toHaveText(
			'Eins. Zwei.'
		);
		await page.unroute(/\?\/(save|import)$/);

		await saveKeepingForm(page);
		await importDocx(page, 'de', [{ text: 'Importierter Text.' }]);
		await expect(page.getByTestId('import-error')).toHaveCount(0);
		await expect(page.getByTestId('body-de')).toHaveValue('Importierter Text.');
		await saveKeepingForm(page);
		await gotoAdmin(page, url);
		await expect(page.getByTestId('body-de')).toHaveValue('Importierter Text.');
	});

	test('an import beside an unsaved text does not hide that somebody else saved', async ({
		page
	}) => {
		const url = await draftVersion(page);
		await saveBodies(page, 'Eins.');
		await page.getByTestId('locale-tab-en').click();
		await typeText(page, 'en', ' Mine.');

		const other = await page.context().newPage();
		await gotoAdmin(other, url);
		await other.getByTestId('locale-tab-en').click();
		await typeText(other, 'en', ' Theirs.');
		await submitAndWait(other, 'save-bar-save', '?/save');
		await expect(other.getByTestId('save-bar')).toHaveCount(0);
		await other.close();

		await importDocx(page, 'de', [{ text: 'Importierter Text.' }]);
		await submitAndWait(page, 'save-bar-save', '?/save');
		await expect(page.getByTestId('stale-edit')).toBeVisible();
	});

	test('the agreement itself, saved twice and edited while a save runs', async ({ page }) => {
		const url = (await draftVersion(page)).replace(/\/versions\/[0-9a-f-]{36}$/, '');
		await gotoAdmin(page, '/de/admin/agreements');
		await page.locator(`a[href$="${new URL(url).pathname.replace(/^\/de/, '')}"]`).click();
		await expect(page.getByTestId('agreement-state-sentence')).toBeVisible();
		const name = page.getByTestId('agreement-name-de');
		const description = page.getByTestId('agreement-description-de');

		await name.fill('Eins');
		await saveKeepingForm(page);
		await description.fill('Zwei');
		await saveKeepingForm(page);
		await name.fill('Drei');
		await editDuringSave(page, () => description.fill('Vier'), 'Beschreibung (Deutsch)');
		await editDuringSave(page, () => description.fill('Fünf'), 'Beschreibung (Deutsch)');
		await saveKeepingForm(page);

		await gotoAdmin(page, url);
		await expect(name).toHaveValue('Drei');
		await expect(description).toHaveValue('Fünf');
		await expect(page.getByTestId('agreement-identifier')).toHaveText(/^draft-/);
	});
});

test('opening a saved text in every style leaves the page with nothing to save', async ({
	page
}) => {
	// Milkdown writes this text back differently than it was saved.
	const url = await draftVersion(page);
	await fillBody(
		page,
		'de',
		'# Titel\n\n## Abschnitt\n\n* eins\n* zwei\n\n- drei\n\n1. erstens\n2. zweitens\n\n_kursiv_, *auch kursiv*, __fett__ und **auch fett**\n\n---\n\nZeile  \numbrochen'
	);
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);

	await gotoAdmin(page, url);
	await expect(page.getByTestId('body-de-editor')).toContainText('auch fett');
	// The editor's listener is debounced, so a false change would show only later.
	await page.waitForTimeout(500);
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
});
