import type { Page } from '@playwright/test';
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
import { awaitHydration } from '../helpers/hydration';

test('an operator creates an agreement in the editor and names it in both locales', async ({
	page
}) => {
	await signInAsAdmin(page);

	const stamp = Date.now();
	await gotoAdmin(page, '/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`Gegenseitige Geheimhaltung ${stamp}`);
	// The create page is the editor, and its save says it creates.
	await expect(page.getByTestId('save-bar-save')).toHaveText('Anlegen');
	await submitAndWait(page, 'save-bar-save', '/admin/agreements/new');

	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);
	await awaitHydration(page);
	// The name given on create is the German one, and the identifier is made from it.
	await expect(page.getByTestId('agreement-name-de')).toHaveValue(
		`Gegenseitige Geheimhaltung ${stamp}`
	);
	await expect(page.getByTestId('agreement-identifier')).toHaveText(
		`gegenseitige-geheimhaltung-${stamp}`
	);

	await page.getByTestId('locale-tab-en').click();
	await page.getByTestId('agreement-name-en').fill('Mutual NDA');
	await expect(page.getByTestId('save-bar-changes')).toContainText('Name (English)');
	// Never "publish": the names reach requesters only through a version.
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
	// One save is all or nothing: the German name went with the refusal.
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

	// The blocked reason §5.2 requires: an agreement nobody can be asked to sign
	// must say so where an operator looks, not at the click-through.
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

	// Asked and left there, nothing is posted and the agreement still has no version.
	expect(await openConfirm(page, 'agreement-new-version')).toContain(
		'Fassung 1 als leeren Entwurf anlegen?'
	);
	await gotoAdmin(page, agreement);
	await expect(page.getByTestId('agreement-versions-empty')).toBeVisible();

	// While the names have unsaved changes it waits for them.
	await page.getByTestId('agreement-name-de').fill('Geändert');
	await expect(page.getByTestId('agreement-new-version')).toBeDisabled();
	await page.getByTestId('save-bar-discard').click();
	await expect(page.getByTestId('agreement-new-version')).toBeEnabled();

	// Confirmed, it lands on the new draft.
	await createVersion(page);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');
	// The rich-text editor once brought a stylesheet whose `.hidden` took the
	// console's sidebar away once it had loaded.
	await expect(page.getByTestId('body-de-editor').locator('.ProseMirror')).toBeVisible();
	await expect(page.locator('#admin-nav')).toBeVisible();
	await gotoAdmin(page, agreement);
	await expect(page.getByTestId('version-1')).toBeVisible();
});

test("a version's breadcrumb leads back through its agreement", async ({ page }) => {
	const url = await draftVersion(page);
	const agreement = url.replace(/\/versions\/[0-9a-f-]{36}$/, '');

	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Fassung 1');
	// The tab reads the whole trail backwards, the agreement included.
	await expect(page).toHaveTitle(/^Fassung 1 – draft-.+ – Vereinbarungen – /);
	await page.getByTestId('admin-breadcrumb-parent').getByRole('link').click();
	await expect(page).toHaveURL(agreement);
});

test('the preview follows the text as it is typed, and names what the save would refuse', async ({
	page
}) => {
	await draftVersion(page);
	await expect(page.getByTestId('preview-de')).toContainText('Noch kein Text.');

	// Previewed before any save: the same parser and renderer, in the page.
	await fillBody(page, 'de', '# Vertrag\n\nText mit **fett**.');
	await expect(page.getByTestId('preview-de').getByText('fett')).toBeVisible();
	await expect(page.getByTestId('save-bar')).toBeVisible();

	// An element agreements cannot show is named in words, not as a node type.
	await fillBody(page, 'de', '<script>alert(1)</script>');
	await expect(page.getByTestId('preview-refused-de')).toContainText('HTML');

	// Refused at the form, not at render: the same discipline as RULE_PATTERN.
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
	// Unsaved, it waits for the save.
	await expect(page.getByTestId('version-publish')).toBeDisabled();
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);

	await expect(page.getByTestId('version-publish')).toBeDisabled();
	await expect(page.getByTestId('version-incomplete')).toHaveText(
		'Zum Veröffentlichen fehlt noch der gespeicherte Text auf Englisch.'
	);

	// Asserted as the positive `Entwurf` from a fresh load, never as a negated
	// matcher: one is satisfied by an element that is missing entirely.
	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');
});

test('a published version is read-only, and offers no second publish', async ({ page }) => {
	const url = await draftVersion(page);

	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '# Agreement');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('version-publish')).toBeEnabled();

	// The confirmation says what publishing does before anything happens.
	const question = await openConfirm(page, 'version-publish');
	expect(question).toContain('Fassung 1 veröffentlichen?');
	expect(question).toContain('Veröffentlichen setzt diese Fassung in Kraft');
	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');

	await publishVersion(page);

	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('In Kraft');
	await expect(page.getByTestId('version-sentence')).toContainText('Für Änderungen legen Sie');
	// No editor, no import, no publish: the text is what requesters sign.
	await expect(page.getByTestId('preview-de')).toContainText('Vertrag');
	await expect(page.getByTestId('body-de-editor')).toHaveCount(0);
	await expect(page.getByTestId('import-file-de')).toHaveCount(0);
	await expect(page.getByTestId('version-publish')).toHaveCount(0);

	// The agreement says which version is in force, and its save still never
	// reads "publish".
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

	// The same version saved again from a second tab moves it past what this
	// page loaded.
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
	// Every submitted body is validated before any of them is written, so a
	// bad locale must leave every locale exactly as it was.
	await draftVersion(page);

	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '<script>alert(1)</script>');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('body-not-in-subset')).toContainText('Englisch');

	// Reload from the server: neither locale's body made it into the database.
	page.once('dialog', (dialog) => dialog.accept());
	await gotoAdmin(page, page.url());
	await expect(page.getByTestId('body-de')).toHaveValue('');
	await expect(page.getByTestId('body-en')).toHaveValue('');
});

test('imports a docx into a draft body without saving it, and previews it', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));

	// Choosing the file imports it: the button is the way without JavaScript.
	const imported = page.waitForResponse(
		(response) => response.request().method() === 'POST' && response.url().includes('?/import')
	);
	await importBody(page, 'de', {
		name: 'nda.docx',
		mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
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
	// Imported is not saved: the bar says there is something to save.
	await expect(page.getByTestId('save-bar')).toBeVisible();

	// Import writes nothing (P3.22): a reload must show the body as it was.
	page.once('dialog', (dialog) => dialog.accept());
	await page.reload();
	await awaitHydration(page);
	await expect(page.getByTestId('body-de')).not.toHaveValue(/Vertraulichkeitsvereinbarung/);
});

// The discard draws the editor again; the import must not land in it a second
// time, unannounced, as the text the page believes is saved.
test('discarding an import leaves the saved text, and nothing unsaved', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));
	for (const locale of ['de', 'en']) await fillBody(page, locale, `Gespeichert ${locale}.`);
	await submitAndWait(page, 'save-bar-save', '?/save');

	await importBody(page, 'de', {
		name: 'nda.docx',
		mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		buffer: Buffer.from(docxWith([{ text: 'Importierter Text.' }]))
	});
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

	// The next import is a new one, the same file or not.
	await importBody(page, 'de', {
		name: 'nda.docx',
		mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		buffer: Buffer.from(docxWith([{ text: 'Importierter Text.' }]))
	});
	await expect(page.getByTestId('body-de')).toHaveValue(/Importierter Text/);
	await expect(page.getByTestId('save-bar')).toBeVisible();
});

// Building an editor waits for its script; every text that arrives meanwhile
// asks for another build, and only one may end up on the page.
test('imports arriving while the editor is still starting leave one editor', async ({ page }) => {
	const url = await draftVersion(page);

	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	let holding = 0;
	await page.route('**/_app/immutable/**/*.js', async (route) => {
		const response = await route.fetch();
		if ((await response.text()).includes('ProseMirror-widget')) {
			holding += 1;
			await held;
		}
		await route.fulfill({ response });
	});
	// Not `gotoAdmin`: it waits for the network, which is what is held. The
	// editor asks for its script once mounted, so the page has started by then.
	await page.goto(url);
	await expect.poll(() => holding).toBeGreaterThan(0);

	for (const text of ['Erster Import.', 'Zweiter Import.']) {
		await importBody(page, 'de', {
			name: 'nda.docx',
			mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
			buffer: Buffer.from(docxWith([{ text }]))
		});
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

// The save resets its form, and the field behind the editor has to come out of
// that holding the saved text: it is what the next change is measured against.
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

	// Changed and put back: nothing to save.
	await surface.click();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.type('x');
	await expect(page.getByTestId('save-bar')).toBeVisible();
	await expect(publish).toBeDisabled();
	await page.keyboard.press('Backspace');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
	await expect(publish).toBeEnabled();

	// Cleared: the saved text is not what the page shows.
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('Delete');
	await expect(surface).toHaveText('');
	await expect(page.getByTestId('save-bar')).toBeVisible();
	await expect(publish).toBeDisabled();
});

// The server trims what it stores and the editor writes a closing line break,
// so the loaded text and the restored one differ by it.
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
			// Both languages' editors, once each.
			if (target instanceof Element && target.classList.contains('ProseMirror') && failed < 2) {
				failed += 1;
				throw new Error('No editor this time');
			}
			return observe.call(this, target, options);
		};
	});
	await page.goto(url);
	// The field itself, until there is an editor over it.
	await expect(page.getByTestId('body-de')).toBeVisible();

	await importBody(page, 'de', {
		name: 'nda.docx',
		mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		buffer: Buffer.from(docxWith([{ text: 'Importierter Text.' }]))
	});
	const surface = page.getByTestId('body-de-editor').locator('.ProseMirror');
	await expect(surface).toHaveCount(1);
	await expect(surface).toHaveText('Importierter Text.');
	await expect(page.getByTestId('body-de')).toBeHidden();
	await expect(page.getByTestId('save-bar')).toBeVisible();
});

test.describe('an agreement version without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	/** A draft, made over the forms alone. */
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
			mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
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
	// With JavaScript the file imports when chosen; the button is no-JS only.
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
	// The failure this guards is silent: a keystroke that never reaches the
	// hidden field produces a passing save over a body that was never written.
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

	// The server stored it and the page reads it back: the editor's document
	// reached the field the form posted.
	await expect(page.getByTestId('preview-de')).toContainText(typed);
	// Opening a saved text changes nothing by itself.
	await expect(page.getByTestId('save-bar')).toHaveCount(0);

	// §14 asks for the journey through to publication, because a body that saves
	// but cannot be published is a body nobody can be asked to sign.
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

	// Emptied in English and saved from German: the refusal opens English.
	await fillBody(page, 'en', '');
	await page.getByTestId('locale-tab-de').click();
	await expect(page.getByTestId('preview-en')).toBeHidden();
	await submitAndWait(page, 'save-bar-save', '?/save');

	await expect(page.getByTestId('body-error-en')).toHaveText(
		'Eine gespeicherte Übersetzung lässt sich nicht durch Leeren entfernen. Geben Sie den Text wieder ein.'
	);
	await expect(page.getByTestId('save-bar')).toBeVisible();

	// The text is still stored.
	page.once('dialog', (dialog) => dialog.accept());
	await gotoAdmin(page, url);
	await page.getByTestId('locale-tab-en').click();
	await expect(page.getByTestId('preview-en')).toContainText('Agreement');
});

test('reports a node the server refuses, which the editor cannot show', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));

	// Straight into the hidden field, which is what a paste of raw Markdown or a
	// client with the editor disabled produces. §5.1: the client schema is a
	// convenience, the server refusal is the control.
	await fillBody(page, 'de', '| a | b |\n| - | - |\n\n![x](https://example.test/x.png)');
	await expect(page.getByTestId('preview-refused-de')).toContainText('Bild');

	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('body-not-in-subset')).toContainText('Bild');
});

test('a published version can be retired from its page, once confirmed', async ({ page }) => {
	// NDA-VERSION-RETIRE-UNREACHABLE: the column `effectiveVersion` filters on
	// had no operator-reachable writer. A draft offers no control for it.
	const url = await draftVersion(page);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');
	await expect(page.getByTestId('version-retire')).toHaveCount(0);

	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '# Agreement');
	await submitAndWait(page, 'save-bar-save', '?/save');
	await publishVersion(page);

	await openConfirm(page, 'version-retire');
	await submitAndWait(page, 'version-retire-confirm', '?/retire');

	// Positive, and from a fresh load: the badge reads the stored column.
	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('Außer Kraft');
	await expect(page.getByTestId('editor-state')).toHaveText('Außer Kraft');
	await expect(page.getByTestId('version-retire')).toHaveCount(0);

	// The agreement was published once and has nothing in force now.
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

	// From the agreement: the text in force, said in the confirmation.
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

	// From a version's own page: that version's text.
	await gotoAdmin(page, first);
	await openConfirm(page, 'version-copy');
	await submitAndWait(page, 'version-copy-confirm', '?/createVersion');
	await expect(page).toHaveURL(/\/versions\/[0-9a-f-]{36}$/);
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Fassung 3');
	await expect(page.getByTestId('preview-de')).toContainText('Erste Fassung.');
});

test('opening a saved text in every style leaves the page with nothing to save', async ({
	page
}) => {
	// Milkdown re-serialises what it loads; a text it writes back differently
	// must not read as an edit nobody made.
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
	// Give the editor's debounced listener a chance to fire, then look.
	await page.waitForTimeout(500);
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
});
