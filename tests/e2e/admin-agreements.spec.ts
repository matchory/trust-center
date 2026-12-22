import { expect, test } from './fixtures';
import { draftVersion, fillBody, gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { docxWith } from '../helpers/docx';
import { awaitHydration } from '../helpers/hydration';

test('an operator creates an agreement and names it in both locales', async ({ page }) => {
	await signInAsAdmin(page);

	const stamp = Date.now();
	await gotoAdmin(page, '/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`Gegenseitige Geheimhaltung ${stamp}`);
	await submitAndWait(page, 'agreement-create', '/admin/agreements/new');

	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);
	await expect(page.getByTestId('agreement-name-de')).toHaveValue(
		`Gegenseitige Geheimhaltung ${stamp}`
	);
	await expect(page.locator('input[name="slug"]')).toHaveValue(
		`gegenseitige-geheimhaltung-${stamp}`
	);

	await page.getByTestId('agreement-name-en').fill('Mutual NDA');
	await submitAndWait(page, 'agreement-save-translations', '?/saveTranslations');

	await gotoAdmin(page, '/admin/agreements');
	await expect(page.getByText(`Gegenseitige Geheimhaltung ${stamp}`)).toBeVisible();
});

test('a description without its name is refused under the name, not dropped', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`nameless-${Date.now()}`);
	await submitAndWait(page, 'agreement-create', '/admin/agreements/new');
	await expect(page).toHaveURL(/\/admin\/agreements\/[0-9a-f-]{36}$/);
	await awaitHydration(page);

	await page.getByTestId('agreement-name-de').fill('Geheimhaltung');
	await page.getByTestId('agreement-description-en').fill('Both parties keep it secret.');
	await submitAndWait(page, 'agreement-save-translations', '?/saveTranslations');

	await expect(page.getByTestId('agreement-name-required-en')).toBeVisible();
});

test('a new agreement has no effective version', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/admin/agreements/new');
	await page.getByTestId('agreement-name').fill(`draft-${Date.now()}`);
	await submitAndWait(page, 'agreement-create', '/admin/agreements/new');

	await expect(page.getByTestId('agreement-no-effective-version')).toBeVisible();
});

test("a version's breadcrumb leads back through its agreement", async ({ page }) => {
	const url = await draftVersion(page);
	const agreement = url.replace(/\/versions\/[0-9a-f-]{36}$/, '');

	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Fassung 1');
	await expect(page).toHaveTitle(/^Fassung 1 – draft-.+ – Vereinbarungen – /);
	await page.getByTestId('admin-breadcrumb-parent').getByRole('link').click();
	await expect(page).toHaveURL(agreement);
});

test('a body is previewed before it can be published, and a bad body is refused', async ({
	page
}) => {
	const url = (await draftVersion(page)).replace(/\/versions\/[0-9a-f-]{36}$/, '');

	await fillBody(page, 'de', '<script>alert(1)</script>');
	await submitAndWait(page, 'version-save', '?/saveBody');
	await expect(page.getByTestId('body-not-in-subset')).toBeVisible();

	await fillBody(page, 'de', '# Vertrag\n\nText mit **fett**.');
	await fillBody(page, 'en', '# Agreement\n\nText with **bold**.');
	await submitAndWait(page, 'version-save', '?/saveBody');

	await expect(page.getByTestId('agreement-body').getByText('fett')).toBeVisible();

	await submitAndWait(page, 'version-publish', '?/publish');
	await gotoAdmin(page, url);
	await expect(page.getByTestId('agreement-effective-version')).toHaveText(/1/);
});

test('publishing is refused while a locale has no body', async ({ page }) => {
	const url = await draftVersion(page);

	await fillBody(page, 'de', '# Nur Deutsch');
	await submitAndWait(page, 'version-save', '?/saveBody');

	// The save's settle: landing late, its result would replace the refusal below in `form`.
	await expect(page.getByTestId('agreement-body').getByText('Nur Deutsch')).toBeVisible();

	await submitAndWait(page, 'version-publish', '?/publish');

	await expect(page.getByTestId('version-incomplete')).toBeVisible();

	// Never a negated matcher: a missing element satisfies it.
	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');
});

test('a version cannot be published twice', async ({ page }) => {
	await draftVersion(page);

	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '# Agreement');
	await submitAndWait(page, 'version-save', '?/saveBody');
	await submitAndWait(page, 'version-publish', '?/publish');

	// The first publish's settle, which would race the second submit.
	await expect(page.getByTestId('version-status')).toHaveText(/in Kraft/);

	await submitAndWait(page, 'version-publish', '?/publish');
	await expect(page.getByTestId('version-already-published')).toBeVisible();
});

test('a publish from a page opened before another save is refused as stale', async ({ page }) => {
	const url = await draftVersion(page);
	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '# Agreement');
	await submitAndWait(page, 'version-save', '?/saveBody');
	await expect(page.getByTestId('agreement-body').getByText('Agreement')).toBeVisible();

	const other = await page.context().newPage();
	await other.goto(url);
	await awaitHydration(other);
	await fillBody(other, 'en', '# Agreement\n\nChanged elsewhere.');
	await submitAndWait(other, 'version-save', '?/saveBody');
	await expect(other.getByTestId('agreement-body').getByText('Changed elsewhere.')).toBeVisible();
	await other.close();

	await submitAndWait(page, 'version-publish', '?/publish');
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
	await submitAndWait(page, 'version-save', '?/saveBody');
	await expect(page.getByTestId('body-not-in-subset')).toBeVisible();

	await gotoAdmin(page, page.url());
	await expect(page.getByTestId('body-de')).toHaveValue('');
	await expect(page.getByTestId('body-en')).toHaveValue('');
	await expect(page.getByTestId('agreement-body')).toHaveCount(0);
});

test('imports a docx into a draft body without saving it', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));

	await page.getByTestId('import-file-de').setInputFiles({
		name: 'nda.docx',
		mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		buffer: Buffer.from(
			docxWith([
				{ text: 'Vertraulichkeitsvereinbarung', heading: true },
				{ text: '1. Definitionen.' }
			])
		)
	});

	await submitAndWait(page, 'import-submit-de', '?/import');

	await expect(page.getByTestId('body-de')).toHaveValue(/Vertraulichkeitsvereinbarung/);

	await page.reload();
	await awaitHydration(page);
	await expect(page.getByTestId('body-de')).not.toHaveValue(/Vertraulichkeitsvereinbarung/);
});

test('saves what was typed in the editor, and previews it from the server', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));

	const typed = `Geheimhaltung ${Date.now()}`;
	await page.getByTestId('body-de-editor').click();
	await page.keyboard.type(typed);

	await submitAndWait(page, 'version-save', '?/saveBody');
	await page.reload();
	await awaitHydration(page);

	await expect(page.getByTestId('agreement-body').first()).toContainText(typed);

	await page.getByTestId('body-en-editor').click();
	await page.keyboard.type(typed);
	await submitAndWait(page, 'version-save', '?/saveBody');
	await submitAndWait(page, 'version-publish', '?/publish');

	await expect(page.getByTestId('version-status')).toContainText(/in force|in Kraft/i);
});

test('reports a node the server refuses, which the editor cannot show', async ({ page }) => {
	await gotoAdmin(page, await draftVersion(page));

	await fillBody(page, 'de', '| a | b |\n| - | - |\n\n![x](https://example.test/x.png)');

	await submitAndWait(page, 'version-save', '?/saveBody');
	await expect(page.getByTestId('body-not-in-subset')).toBeVisible();
});

test('a published version can be retired from its page', async ({ page }) => {
	const url = await draftVersion(page);
	await expect(page.getByTestId('version-status')).toHaveText('Entwurf');
	await expect(page.getByTestId('version-retire')).toHaveCount(0);

	await fillBody(page, 'de', '# Vertrag');
	await fillBody(page, 'en', '# Agreement');
	await submitAndWait(page, 'version-save', '?/saveBody');
	await submitAndWait(page, 'version-publish', '?/publish');
	// The publish's settle, which would race the next submit.
	await expect(page.getByTestId('version-status')).toHaveText(/in Kraft/);

	page.once('dialog', (dialog) => dialog.accept());
	await submitAndWait(page, 'version-retire', '?/retire');

	await gotoAdmin(page, url);
	await expect(page.getByTestId('version-status')).toHaveText('Außer Kraft');
	await expect(page.getByTestId('version-retire')).toHaveCount(0);
});
