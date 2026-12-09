import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

test('the console opens on the Overview, with its four tiles', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	// No longer a redirect: phase 2 parked /admin at Insights and said this
	// phase takes it back (spec §9.8).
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

	// Every admin path starts with /admin, so this is the one entry a prefix
	// match gets wrong — in the nav and in the breadcrumb alike.
	await gotoAdmin(page, '/en/admin/grants');
	await expect(entry).not.toHaveAttribute('aria-current', 'page');
	await expect(page.getByTestId('admin-breadcrumb')).toContainText('Grants');
});

test('the Overview carries its attention and portal panels', async ({ page }) => {
	// Asserted as the panels *arriving*. The e2e database gains rows as other
	// specs run, so "nothing is wrong" is not a state this suite can guarantee
	// — the empty branch is covered by the integration case instead.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await expect(page.getByTestId('overview-attention')).toBeVisible();
	await expect(page.getByTestId('overview-portal')).toBeVisible();
});

test('the Overview says the archive is off, not up to date, on the default deployment', async ({
	page
}) => {
	// The e2e deployment sets no AUDIT_SINK_* variables. "Nothing is behind"
	// was once the sentence here too, which is not true of an archive that is
	// not archiving.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await expect(page.getByTestId('overview-archive')).toHaveText('Switched off');
});

test('the embedded table keeps its segment across a reload', async ({ page }) => {
	// §11: segment state lives in the query string, which is the point of
	// putting it there — the view is shareable and survives a reload.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin');

	await page.getByTestId('overview-requests-segment-decided').click();
	await expect(page).toHaveURL(/\?requests=decided$/);

	await page.reload();
	// `true`, not `page`: `SegmentedFilter` marks its selected pill
	// `aria-current="true"`, and the assertion follows the component rather
	// than what the call site intended.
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
