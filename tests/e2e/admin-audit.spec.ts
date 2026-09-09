import { expect, test } from './fixtures';
import { gotoAdmin, signInAsAdmin, signInAsApprover } from '../helpers/admin';

test('an admin reads the audit log and narrows it by action', async ({ page }) => {
	// Signing in is itself an audited event, so the log is never empty here and
	// the action asserted on below is one this test just caused.
	await signInAsAdmin(page);

	await gotoAdmin(page, '/de/admin/audit');
	await expect(page.getByRole('heading', { name: 'Audit-Log' })).toBeVisible();
	const unfiltered = await page.getByTestId(/^audit-[0-9a-f-]{36}$/).count();
	expect(unfiltered).toBeGreaterThan(0);

	await page.getByTestId('audit-filter-action').fill('staff.login.succeeded');
	await page.getByTestId('audit-filter-apply').click();

	// The filter is in the URL, which is what makes a filtered view shareable.
	await expect(page).toHaveURL(/[?&]action=staff\.login\.succeeded/);

	const actions = page.getByTestId(/^audit-action-/);
	await expect(actions.first()).toBeVisible();
	for (const text of await actions.allTextContents()) {
		expect(text).toBe('staff.login.succeeded');
	}

	// A filter matching nothing empties the table rather than erroring.
	await gotoAdmin(page, '/de/admin/audit?action=nothing.matches.this');
	await expect(page.getByTestId(/^audit-action-/)).toHaveCount(0);
	await expect(page.getByText('Keine Einträge vorhanden.')).toBeVisible();
});

test('the nav scrolls while the org and user blocks stay put', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	// This replaces an assertion that the sidebar seated every entry without
	// scrolling, which cost a day to establish and is now deliberately false:
	// 20 entries with icons and German labels do not fit at 1440x900, and
	// §7.2 makes the nav a scroll region rather than a rhythm to tune. Do not
	// "fix" this back to a height comparison — it would fail by design.
	//
	// What replaces it is the property that made the old assertion worth
	// having: the last entry must be reachable. Playwright's toBeVisible()
	// passes for an element scrolled out of an overflow container, which is
	// how two entries stayed clipped through thirteen task reviews and a green
	// suite, so reaching it is asserted by scrolling to it and comparing
	// positions rather than by visibility.
	const nav = page.getByRole('navigation');
	const last = page.getByTestId('admin-nav-audit');
	const org = page.getByTestId('admin-org');
	const footer = page.getByTestId('staff-email');

	const orgBefore = await org.boundingBox();
	const footerBefore = await footer.boundingBox();

	await last.scrollIntoViewIfNeeded();
	await expect(last).toBeInViewport();

	// The pinned blocks did not travel with the nav's scroll.
	expect((await org.boundingBox())?.y).toBeCloseTo(orgBefore!.y, 0);
	expect((await footer.boundingBox())?.y).toBeCloseTo(footerBefore!.y, 0);

	// And the nav really is the thing that scrolled, rather than the page.
	expect(await nav.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
});

test('an approver is refused the audit log and is not offered it in the nav', async ({ page }) => {
	await signInAsApprover(page);

	// The nav hides what the route refuses — the approver sees the triage
	// queue it is there for, and no audit link at all.
	await expect(page.getByTestId('admin-nav-requests')).toBeVisible();
	await expect(page.getByTestId('admin-nav-audit')).toHaveCount(0);

	const response = await gotoAdmin(page, '/de/admin/audit');
	expect(response?.status()).toBe(403);
	await expect(page.getByText(/restricted to administrators/i)).toBeVisible();
});
