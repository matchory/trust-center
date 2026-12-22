import { expect, test } from './fixtures';
import { awaitHydration } from '../helpers/hydration';

test('redirects the unprefixed root to the negotiated locale', async ({ browser }) => {
	// The suite pins `use.locale`, so only these contexts exercise the Accept-Language negotiation.
	const deContext = await browser.newContext({ locale: 'de-DE' });
	const enContext = await browser.newContext({ locale: 'en-GB' });

	try {
		const dePage = await deContext.newPage();
		const enPage = await enContext.newPage();

		await dePage.goto('/');
		await enPage.goto('/');

		await expect(dePage).toHaveURL(/\/de$/);
		await expect(enPage).toHaveURL(/\/en$/);
	} finally {
		await deContext.close();
		await enContext.close();
	}
});

test('marks the negotiated redirect as varying by Accept-Language', async ({ request }) => {
	const response = await request.get('/', { maxRedirects: 0 });
	expect(response.status()).toBe(302);
	expect(response.headers()['vary']).toMatch(/accept-language/i);
});

test('serves German under /de and English under /en', async ({ page }) => {
	await page.goto('/de');
	await expect(page.getByTestId('header-request-access')).toHaveText('Zugang anfragen');
	await expect(page.locator('html')).toHaveAttribute('lang', 'de');

	await page.goto('/en');
	await expect(page.getByTestId('header-request-access')).toHaveText('Request access');
	await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('sets no cookies on the public portal', async ({ page, context }) => {
	await page.goto('/de');
	expect(await context.cookies()).toHaveLength(0);
});

test('falls through an uncompiled prefix to ordinary routing, which 404s', async ({ page }) => {
	const response = await page.goto('/fr');
	expect(response?.status()).toBe(404);
});

test('updates rendered messages on client-side navigation between locales', async ({ page }) => {
	await page.goto('/de');
	await expect(page.getByTestId('header-request-access')).toHaveText('Zugang anfragen');

	// Clicked before hydration, the link is a full document load, which loses the marker.
	await awaitHydration(page);

	// On `window`, which a full load resets; hydration could remove a marker put in the DOM.
	await page.evaluate(() => {
		(window as unknown as { __navMarker?: boolean }).__navMarker = true;
	});

	await page.getByTestId('locale-switch-en').click();

	await expect(page.getByTestId('header-request-access')).toHaveText('Request access');
	await expect(page.locator('html')).toHaveAttribute('lang', 'en');

	const markerSurvived = await page.evaluate(
		() => (window as unknown as { __navMarker?: boolean }).__navMarker
	);
	expect(markerSurvived).toBe(true);
});
