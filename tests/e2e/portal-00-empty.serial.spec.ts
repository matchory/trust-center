import { expect, test } from './fixtures';

// Named to sort first in the `serial` project, which runs before `app` on the
// freshly provisioned database: these cases need a portal with nothing
// published, and only the start of the run can promise one. Nothing here writes
// to the database, so nothing needs cleaning up.

test('an empty portal offers only the overview in its navigation', async ({ page }) => {
	await page.goto('/en');
	const nav = page.getByRole('navigation', { name: 'Sections' });
	await expect(nav.getByTestId('nav-overview')).toHaveAttribute('aria-current', 'page');
	await expect(nav.getByRole('link')).toHaveCount(1);
});

test('a section with nothing published answers 404 inside the portal shell', async ({ page }) => {
	for (const section of ['documents', 'controls', 'subprocessors', 'faq', 'updates']) {
		const response = await page.goto(`/en/${section}`);
		expect(response?.status(), `/en/${section}`).toBe(404);
		await expect(page.getByTestId('portal-error')).toContainText('This page does not exist');
		await expect(page.getByTestId('header-request-access')).toBeVisible();
	}

	await page.goto('/de/controls');
	await expect(page.getByTestId('portal-error')).toContainText('Diese Seite gibt es nicht');
});

test('the sitemap lists no empty section', async ({ request }) => {
	const body = await (await request.get('/sitemap.xml')).text();
	expect(body).toMatch(/<loc>[^<]*\/en<\/loc>/);
	expect(body).toMatch(/<loc>[^<]*\/en\/subscribe<\/loc>/);
	expect(body).toMatch(/<loc>[^<]*\/en\/request<\/loc>/);
	expect(body).not.toMatch(/\/(documents|controls|subprocessors|faq|updates)</);
});

test('an empty portal shows the title and nothing that would have no rows', async ({ page }) => {
	await page.goto('/en');
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('How we protect your data');
	await expect(page.getByTestId('no-sections')).toBeVisible();
	await expect(page.getByTestId('stand-panel')).toHaveCount(0);
	await expect(page.getByTestId('home-documents')).toHaveCount(0);
	await expect(page.getByTestId('home-controls')).toHaveCount(0);
	await expect(page.getByTestId('home-updates')).toHaveCount(0);
	// No document exists, so there is nothing restricted to explain.
	await expect(page.getByTestId('home-restricted')).toHaveCount(0);
});

// Not a test: the empty home page, compared by eye with the seeded one. Run on
// demand with SHOTS=1; `screenshots/` is git-ignored.
test('screenshot of the empty home page', async ({ page }) => {
	test.skip(!process.env.SHOTS, 'set SHOTS=1 to capture');
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto('/en');
	await expect(page.getByTestId('no-sections')).toBeVisible();
	await page.evaluate(async () => {
		await document.fonts.ready;
	});
	await page.screenshot({ path: 'screenshots/portal/home-empty-1440.png', fullPage: true });
});
