import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

// Serial and named to sort first: an empty controls list exists only on the
// freshly provisioned database, before any other file has seeded a control.

test('an empty controls list offers to create the first control', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/controls');

	await expect(page.getByTestId('controls-empty')).toBeVisible();
	await page.getByTestId('controls-empty-create').click();
	await expect(page).toHaveURL(/\/de\/admin\/controls\/new$/);
});
