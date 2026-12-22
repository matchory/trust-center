import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

test('a label is named, its key made from the name, and pickers show the name', async ({
	page
}) => {
	await signInAsAdmin(page);
	const suffix = randomUUID().slice(0, 8);
	const key = `bestandskunde-${suffix}`;

	await gotoAdmin(page, '/de/admin/labels?new');
	await page.getByTestId('label-name').fill(`Bestandskunde ${suffix}`);
	await submitAndWait(page, 'label-create', '?/create');

	const row = page.getByTestId(`label-row-${key}`);
	await expect(row).toContainText(`Bestandskunde ${suffix}`);
	await expect(row).toContainText(key);

	await row.getByRole('link', { name: `Bestandskunde ${suffix}` }).click();
	await expect(page.getByTestId('label-key-shown')).toHaveText(key);
	await page.getByTestId('label-name').fill(`Kunde seit Jahren ${suffix}`);
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('save-bar')).toBeHidden();
	await expect(page.getByTestId('label-name')).toHaveValue(`Kunde seit Jahren ${suffix}`);

	// The rule form's picker names the label, not its key.
	await gotoAdmin(page, '/de/admin/rules/new');
	await expect(
		page
			.getByTestId('rule-required-label')
			.locator('option', { hasText: `Kunde seit Jahren ${suffix}` })
	).toHaveCount(1);

	// A key another label already has is refused, saying so.
	await gotoAdmin(page, '/de/admin/labels?new');
	await page.getByTestId('label-name').fill('Doppelt');
	await page.getByTestId('label-key').fill(key);
	await submitAndWait(page, 'label-create', '?/create');
	await expect(page.getByTestId('error-key')).toContainText('schon ein anderes Merkmal');

	// Deleting asks first, inside the row, saying what goes with it.
	await gotoAdmin(page, '/de/admin/labels');
	await page.getByTestId(`label-delete-${key}`).click();
	await expect(page.getByTestId(`label-row-${key}`)).toContainText(
		`„Kunde seit Jahren ${suffix}“ wird gelöscht, mit den 0 Angaben`
	);
	await submitAndWait(page, `label-delete-${key}-confirm`, '?/delete');
	await expect(page.getByTestId(`label-row-${key}`)).toHaveCount(0);
});

test('the label editor has a save bar, discards, asks before leaving, and refuses a stale save', async ({
	page
}) => {
	await signInAsAdmin(page);
	const suffix = randomUUID().slice(0, 8);
	const key = `editor-${suffix}`;

	await gotoAdmin(page, '/de/admin/labels?new');
	await page.getByTestId('label-name').fill(`Editor ${suffix}`);
	await submitAndWait(page, 'label-create', '?/create');
	await page
		.getByTestId(`label-row-${key}`)
		.getByRole('link', { name: `Editor ${suffix}` })
		.click();
	await expect(page.getByTestId('label-key-shown')).toHaveText(key);
	const url = page.url();

	// Nothing changed, so no bar.
	await expect(page.getByTestId('save-bar')).toBeHidden();

	// A change shows the bar, naming the field; discarding puts the value back.
	await page.getByTestId('label-description').fill('Entwurf');
	await expect(page.getByTestId('save-bar')).toBeVisible();
	await expect(page.getByTestId('save-bar-changes')).toContainText('Beschreibung');
	await page.getByTestId('save-bar-discard').click();
	await expect(page.getByTestId('save-bar')).toBeHidden();
	await expect(page.getByTestId('label-description')).toHaveValue('');

	// Leaving with an unsaved change asks first; refusing stays on the page.
	await page.getByTestId('label-description').fill('Entwurf');
	let asked = 0;
	page.once('dialog', (dialog) => {
		asked++;
		void dialog.dismiss();
	});
	await page.getByRole('link', { name: 'Merkmale', exact: true }).first().click();
	await expect.poll(() => asked).toBe(1);
	await expect(page).toHaveURL(url);
	await expect(page.getByTestId('label-description')).toHaveValue('Entwurf');

	// A save over what somebody else saved meanwhile is refused, and says so.
	const other = await page.context().newPage();
	await gotoAdmin(other, url);
	await other.getByTestId('label-description').fill('Theirs');
	await submitAndWait(other, 'save-bar-save', '?/save');
	await other.close();
	await submitAndWait(page, 'save-bar-save', '?/save');
	await expect(page.getByTestId('stale-edit')).toBeVisible();
	await gotoAdmin(page, url);
	await expect(page.getByTestId('label-description')).toHaveValue('Theirs');

	// Clean up: the label has no rules or facts, so deleting it is free.
	await gotoAdmin(page, '/de/admin/labels');
	await page.getByTestId(`label-delete-${key}`).click();
	await submitAndWait(page, `label-delete-${key}-confirm`, '?/delete');
	await expect(page.getByTestId(`label-row-${key}`)).toHaveCount(0);
});
