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

// Not the header's request action: it is drawn only while a gated document is published.
test('serves German under /de and English under /en', async ({ page }) => {
	await page.goto('/de');
	await expect(page.getByTestId('skip-to-content')).toHaveText('Zum Inhalt springen');
	await expect(page.locator('html')).toHaveAttribute('lang', 'de');

	await page.goto('/en');
	await expect(page.getByTestId('skip-to-content')).toHaveText('Skip to content');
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

test('switching the language changes the page and what it says its language is', async ({
	page
}) => {
	await page.goto('/de');
	await awaitHydration(page);
	await page.getByTestId('locale-switch-en').click();

	await expect(page.getByTestId('skip-to-content')).toHaveText('Skip to content');
	await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
