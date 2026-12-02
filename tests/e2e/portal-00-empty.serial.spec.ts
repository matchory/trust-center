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
	expect(body).not.toMatch(/\/(documents|controls|subprocessors|faq|updates)</);
});
