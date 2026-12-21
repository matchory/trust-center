import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('an operator picks a theme and it survives a reload', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin');

	// "System" is the default and writes no attribute at all, so the CSS falls
	// through to prefers-color-scheme.
	await expect(page.locator('html')).not.toHaveAttribute('data-theme');

	// One button cycles light → dark → system; two presses from system is dark.
	await page.getByTestId('theme-toggle').click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await page.getByTestId('theme-toggle').click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

	// A cookie, not client state: the point of the form POST is that nothing
	// has to run in the browser for the server to render the right theme.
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

	// Portal responses are cacheable and cookie-free. HTML that varied by a
	// cookie would let a shared cache serve one visitor's theme to another
	// (spec §5.1) — so the attribute is written for admin route ids only.
	await page.goto('/de/documents');
	await expect(page.locator('html')).not.toHaveAttribute('data-theme');
});
