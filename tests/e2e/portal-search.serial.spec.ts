import { CLIENT_ADDRESS_HEADER, expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { awaitHydration } from '../helpers/hydration';
import { cleanupPortal, seedPortal, type PortalSeed } from '../helpers/portal';
import { withBranding } from '../helpers/theme';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

// Serial: the empty-result case asserts on what the portal does not contain, and
// the contact address it needs is a global setting. Everything seeded here is
// removed in afterAll.

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let seed: PortalSeed | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	seed = await seedPortal(db);
});

test.afterAll(async () => {
	try {
		if (seed) await cleanupPortal(db, seed);
	} finally {
		await closeDb?.();
	}
});

test.describe('the field', () => {
	test('searching from the home page lands on a result that links to its row', async ({ page }) => {
		const documentSlug = seed!.documents.request.slug;
		await page.goto('/en');
		await awaitHydration(page);
		await page.getByTestId('search-input').fill('penetr');
		await page.getByTestId('search-input').press('Enter');

		await expect(page).toHaveURL(/\/en\/search\?q=penetr$/);
		await expect(page.getByTestId('search-results')).toBeVisible();
		// A prefix reaches the document, its question and the update about it.
		await expect(
			page.getByTestId(`search-hit-document-${seed!.documents.request.id}`)
		).toBeVisible();
		await expect(page.getByTestId('search-group-answer')).toBeVisible();
		await expect(page.getByTestId('search-group-update')).toBeVisible();

		const hit = page.getByTestId(`search-hit-document-${seed!.documents.request.id}`);
		await expect(hit).toContainText('On request');
		const link = hit.getByRole('link', { name: 'Penetration test summary 2026' });
		await expect(link).toHaveAttribute('href', `/en/documents#document-${documentSlug}`);

		await link.click();
		await expect(page).toHaveURL(new RegExp(`/en/documents#document-${documentSlug}$`));
		await expect(page.locator(`#document-${documentSlug}`)).toBeInViewport();
	});

	test('a question result opens its answer', async ({ page }) => {
		await page.goto('/en/search?q=encrypted');
		await awaitHydration(page);
		const slug = seed!.answers.publicSlugs[0]!;
		const link = page
			.getByTestId(`search-hit-answer-${seed!.answers.publicIds[0]}`)
			.getByRole('link');
		await expect(link).toHaveAttribute('href', `/en/faq#question-${slug}`);
		await link.click();
		await expect(page.locator(`#question-${slug}`)).toHaveJSProperty('open', true);
	});

	test('a control that does not apply is not found', async ({ page }) => {
		await page.goto('/en/search?q=multi-factor');
		// The hit that must exist arrives first; only then is an absence meaningful.
		await expect(page.getByTestId('search-group-control')).toBeVisible();
		await page.goto('/en/search?q=physical+media');
		await expect(page.getByTestId('search-empty')).toBeVisible();
	});

	test('pressing "/" focuses the field, and typing one in a field types it', async ({ page }) => {
		await page.goto('/en');
		await awaitHydration(page);
		await expect(page.getByTestId('search-shortcut')).toBeVisible();
		await expect(page.getByTestId('search-input')).not.toBeFocused();

		await page.keyboard.press('/');
		await expect(page.getByTestId('search-input')).toBeFocused();
		// Pressed inside a field it is a character, not a command.
		await expect(page.getByTestId('search-input')).toHaveValue('');
		await page.keyboard.type('a/b');
		await expect(page.getByTestId('search-input')).toHaveValue('a/b');
	});

	test('with JavaScript disabled the form submits, and no shortcut is promised', async ({
		browser,
		clientAddress
	}) => {
		const context = await browser.newContext({
			javaScriptEnabled: false,
			extraHTTPHeaders: { [CLIENT_ADDRESS_HEADER]: clientAddress }
		});
		try {
			const page = await context.newPage();
			await page.goto('/en');
			await expect(page.getByTestId('search-shortcut')).toHaveCount(0);
			await page.getByTestId('search-input').fill('penetr');
			await page.getByTestId('search-submit').click();
			await expect(page.getByTestId('search-results')).toBeVisible();
			await expect(page).toHaveURL(/\/en\/search\?q=penetr$/);
		} finally {
			await context.close();
		}
	});

	test('the questions page carries the field, and a malformed fragment throws nothing', async ({
		page
	}) => {
		const errors: Error[] = [];
		page.on('pageerror', (error) => errors.push(error));
		await page.goto('/en/faq#%');
		await awaitHydration(page);
		await expect(page.getByTestId('faq-search').getByTestId('search-input')).toBeVisible();
		// Past hydration, so the handler has run; a hash change runs it again.
		await page.evaluate(() => (location.hash = '#%E0%A4%A'));
		await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
		expect(errors).toEqual([]);
	});
});

test.describe('the results page', () => {
	test('shows the query as text and runs nothing', async ({ page }) => {
		const dialogs: string[] = [];
		page.on('dialog', (dialog) => {
			dialogs.push(dialog.message());
			void dialog.dismiss();
		});
		const query = '<script>alert(1)</script>';
		await page.goto(`/en/search?q=${encodeURIComponent(query)}`);
		await expect(page.getByTestId('search-empty-message')).toBeVisible();
		await expect(page.getByTestId('search-empty-message')).toContainText(query);
		await expect(page.getByTestId('search-input')).toHaveValue(query);
		await expect(page.locator('main script')).toHaveCount(0);
		expect(dialogs).toEqual([]);
	});

	test('an empty result says so and offers the documents and the contact address', async ({
		page
	}) => {
		await withBranding(db, { contactEmail: 'ask@nordwind.example' }, async () => {
			await page.goto('/en/search?q=zzzznomatch');
			await expect(page.getByTestId('search-empty')).toBeVisible();
			await expect(page.getByTestId('search-empty-message')).toHaveText(
				'Nothing matches “zzzznomatch”.'
			);
			await expect(page.getByTestId('search-empty').getByRole('link')).toHaveText([
				'Browse all documents',
				'Contact us'
			]);
			await expect(page.getByRole('link', { name: 'Contact us' })).toHaveAttribute(
				'href',
				'mailto:ask@nordwind.example'
			);
			await expect(page.getByRole('link', { name: 'Browse all documents' })).toHaveAttribute(
				'href',
				'/en/documents'
			);
		});
	});

	test('a request without a query shows the form and nothing else', async ({ page }) => {
		await page.goto('/en/search');
		await expect(page.getByTestId('search-input')).toBeVisible();
		await expect(page.getByTestId('search-intro')).toContainText('Searches documents');
		await expect(page.getByTestId('search-results')).toHaveCount(0);
		await expect(page.getByTestId('search-empty')).toHaveCount(0);
		await expect(page.getByTestId('portal-error')).toHaveCount(0);
	});

	test('is never cached, indexed or given a cookie', async ({ page, context }) => {
		const response = await page.goto('/en/search?q=penetr');
		expect(response?.status()).toBe(200);
		expect(response?.headers()['cache-control']).toContain('no-store');
		await expect(page.getByTestId('search-results')).toBeVisible();
		await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
			'content',
			'noindex, nofollow'
		);
		expect(await context.cookies()).toHaveLength(0);
	});

	test('answers in German under /de', async ({ page }) => {
		await page.goto('/de/search?q=notfallplan');
		await expect(page.getByTestId('search-results')).toBeVisible();
		await expect(page.getByTestId('search-input')).toHaveAccessibleName('Trust Center durchsuchen');
		await expect(page.getByTestId('search-summary')).toHaveText('1 Treffer für „notfallplan“');
	});
});

test('the 61st search in a minute from one address is refused with a message', async ({
	page,
	request
}) => {
	for (let count = 1; count <= 60; count++) {
		const response = await request.get('/en/search?q=penetr');
		expect(response.status(), `search ${count}`).toBe(200);
	}

	const response = await page.goto('/en/search?q=penetr');
	expect(response?.status()).toBe(429);
	expect(response?.headers()['cache-control']).toContain('no-store');
	expect(Number(response?.headers()['retry-after'])).toBeGreaterThan(0);
	await expect(page.getByTestId('search-throttled')).toHaveText(
		'Too many searches. Please wait a minute.'
	);
	// The page that opens the form is free: only a query costs.
	const form = await page.goto('/en/search');
	expect(form?.status()).toBe(200);
});

// Not a test: a look at the search field and its results, run on demand with
// SHOTS=1. `screenshots/` is git-ignored.
test.describe('screenshots', () => {
	test.skip(!process.env.SHOTS, 'set SHOTS=1 to capture');

	const states = [
		{ state: 'home', path: '/en', ready: 'home-search' },
		{ state: 'results', path: '/en/search?q=penetr', ready: 'search-results' },
		{ state: 'empty', path: '/en/search?q=zzzznomatch', ready: 'search-empty' }
	] as const;

	test('the field and its results', async ({ page }) => {
		for (const { state, path, ready } of states) {
			for (const scheme of ['light', 'dark'] as const) {
				for (const [width, height] of [
					[1440, 900],
					[390, 844]
				] as const) {
					// Dark once, at the desktop width.
					if (scheme === 'dark' && (state !== 'results' || width !== 1440)) continue;
					await page.setViewportSize({ width, height });
					await page.emulateMedia({ colorScheme: scheme });
					await page.goto(path);
					await expect(page.getByTestId(ready)).toBeVisible();
					await page.evaluate(async () => {
						await document.fonts.ready;
					});
					await page.screenshot({
						path: `screenshots/portal/search-${state}-${scheme}-${width}.png`,
						fullPage: true
					});
					if (width === 390) {
						// No horizontal scroll at the narrow width.
						expect(
							await page.evaluate(
								() => document.documentElement.scrollWidth <= document.documentElement.clientWidth
							)
						).toBe(true);
					}
				}
			}
		}
	});
});
