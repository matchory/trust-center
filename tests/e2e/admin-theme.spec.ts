import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('an operator picks a theme and it survives a reload', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin');

	await expect(page.locator('html')).not.toHaveAttribute('data-theme');

	await page.getByTestId('theme-toggle').click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await page.getByTestId('theme-toggle').click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

	await gotoAdmin(page, '/de/admin/grants');
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

	await page.getByTestId('theme-toggle').click();
	await expect(page.locator('html')).not.toHaveAttribute('data-theme');
});

test('the theme returns the operator to the page they set it from', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	await page.getByTestId('theme-toggle').click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await expect(page).toHaveURL(/\/de\/admin\/grants$/);
});

test('a portal page never carries the attribute, even with the cookie set', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin');
	await page.getByTestId('theme-toggle').click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

	await page.goto('/de/documents');
	await expect(page.locator('html')).not.toHaveAttribute('data-theme');
});
