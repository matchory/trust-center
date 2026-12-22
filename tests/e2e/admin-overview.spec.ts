import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('the console opens on the Overview, with its four tiles', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await expect(page).toHaveURL(/\/en\/admin$/);

	await expect(page.getByTestId('overview-tile-waiting')).toBeVisible();
	await expect(page.getByTestId('overview-tile-grants')).toBeVisible();
	await expect(page.getByTestId('overview-tile-expiring')).toBeVisible();
	await expect(page.getByTestId('overview-tile-blocked')).toBeVisible();
});

test('the Overview is a nav entry, and it is current only on itself', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	const entry = page.getByTestId('admin-nav-admin');
	await expect(entry).toBeVisible();
	await expect(entry).toHaveAttribute('aria-current', 'page');

	// Every admin path starts with /admin, so a prefix match would mark this entry too.
	await gotoAdmin(page, '/en/admin/grants');
	await expect(entry).not.toHaveAttribute('aria-current', 'page');
	await expect(page.getByTestId('admin-breadcrumb')).toContainText('Grants');
});

test('the Overview carries its attention and portal panels', async ({ page }) => {
	// Other specs add rows, so an all-clear overview cannot be asserted here.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await expect(page.getByTestId('overview-attention')).toBeVisible();
	await expect(page.getByTestId('overview-portal')).toBeVisible();
});

test('the Overview says the archive is off, not up to date, on the default deployment', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await expect(page.getByTestId('overview-archive')).toHaveText('Off');
});

test('the embedded table keeps its segment across a reload', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await page.getByTestId('overview-requests-segment-decided').click();
	await expect(page).toHaveURL(/\?requests=decided$/);

	await page.reload();
	await expect(page.getByTestId('overview-requests-segment-decided')).toHaveAttribute(
		'aria-current',
		'true'
	);
});

test('the embedded table links out to the full queue', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await page.getByTestId('overview-requests-all').click();
	await expect(page).toHaveURL(/\/en\/admin\/requests$/);
});
