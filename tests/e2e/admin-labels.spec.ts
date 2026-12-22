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
	await submitAndWait(page, 'label-save', '?/save');
	await expect(page.getByTestId('label-saved')).toBeVisible();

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
