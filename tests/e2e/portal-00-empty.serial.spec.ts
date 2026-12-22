import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb } from '../../src/lib/server/db';
import { accessRequest } from '../../src/lib/server/db/schema';
import { withBranding } from '../helpers/theme';

// Named to sort first in the `serial` project, which runs before `app` on the
// freshly provisioned database: these cases need a portal with nothing
// published, and only the start of the run can promise one. Nothing here writes
// content; the one branding change is put back by `withBranding`.

test('an empty portal offers only the overview in its navigation', async ({ page }) => {
	await page.goto('/en');
	const nav = page.getByRole('navigation', { name: 'Sections' });
	await expect(nav.getByTestId('nav-overview')).toHaveAttribute('aria-current', 'page');
	await expect(nav.getByRole('link')).toHaveCount(1);
	// Nothing gated is published, so nothing can ever be shared: no link to the
	// requester's documents (the header has arrived, per the assertion above).
	await expect(page.getByTestId('header-your-documents')).toHaveCount(0);
});

test('a section with nothing published answers 404 inside the portal shell', async ({ page }) => {
	for (const section of ['documents', 'controls', 'subprocessors', 'faq', 'updates']) {
		const response = await page.goto(`/en/${section}`);
		expect(response?.status(), `/en/${section}`).toBe(404);
		// Never stored: the section must appear as soon as its first item is published.
		expect(response?.headers()['cache-control'], `/en/${section}`).toBe('no-store');
		await expect(page.getByTestId('portal-error')).toContainText('Page not found');
	}

	await page.goto('/de/controls');
	await expect(page.getByTestId('portal-error')).toContainText('Seite nicht gefunden');
});

test('the sitemap lists no empty section', async ({ request }) => {
	const body = await (await request.get('/sitemap.xml')).text();
	expect(body).toMatch(/<loc>[^<]*\/en<\/loc>/);
	expect(body).not.toMatch(/\/(documents|controls|subprocessors|faq|updates)</);
	// Nor the two forms, which here lead nowhere: nothing to request, no topic.
	expect(body).not.toMatch(/\/(subscribe|request)</);
});

test('an empty portal shows the title and nothing that would have no rows', async ({ page }) => {
	await page.goto('/en');
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Trust Center');
	await expect(page.getByTestId('no-sections')).toBeVisible();
	await expect(page.getByTestId('stand-panel')).toHaveCount(0);
	await expect(page.getByTestId('home-documents')).toHaveCount(0);
	await expect(page.getByTestId('home-controls')).toHaveCount(0);
	await expect(page.getByTestId('home-updates')).toHaveCount(0);
	// Nor anything public to pack, so the pack is neither offered nor served.
	await expect(page.getByTestId('home-public-pack')).toHaveCount(0);
	const origin = new URL(page.url()).origin;
	expect((await page.request.post('/en/documents/pack', { headers: { origin } })).status()).toBe(
		404
	);
});

test('with only a status page set, the panel holds that row and nothing else', async ({ page }) => {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl)
		throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
	const { db, close } = createDb(databaseUrl);
	try {
		await withBranding(db, { statusPageUrl: 'https://status.example.com' }, async () => {
			await page.goto('/en');

			const panel = page.getByTestId('stand-panel');
			await expect(panel.getByTestId('stand-status-page')).toBeVisible();
			await expect(panel.locator('dl > div')).toHaveCount(1);
			// Nothing is published, so there is no change to date.
			await expect(panel.getByTestId('stand-last-updated')).toHaveCount(0);
			// A panel is something on the page: the empty-portal notice is not drawn.
			await expect(page.getByTestId('no-sections')).toHaveCount(0);
		});
	} finally {
		await close();
	}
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

test('with nothing gated published, nothing offers a request that could ask for nothing', async ({
	page
}) => {
	// The header's action is gone from every page...
	await page.goto('/en');
	await expect(page.getByTestId('no-sections')).toBeVisible();
	await expect(page.getByTestId('header-request-access')).toHaveCount(0);

	// ...and the request page says so instead of offering the form, while the
	// sign-in form still serves somebody who was invited or holds a grant.
	await page.goto('/en/request');
	await expect(page.getByTestId('request-none')).toContainText(
		'There are no documents to request at the moment.'
	);
	await expect(page.getByTestId('resume-email')).toBeVisible();
	await expect(page.getByTestId('request-submit')).toHaveCount(0);
	await expect(page.getByTestId('request-steps')).toHaveCount(0);
});

test('with nothing to announce, the subscribe page offers no topic and nothing links it', async ({
	page
}) => {
	await page.goto('/en/subscribe');
	await expect(page.getByTestId('subscribe-nothing')).toHaveText(
		'There are no topics to subscribe to yet.'
	);
	await expect(page.getByTestId('subscribe-submit')).toHaveCount(0);
	await expect(page.getByTestId('footer-subscribe')).toHaveCount(0);
});

test('with nothing gated published, the server refuses a request the page would not offer', async ({
	page
}) => {
	const email = `portal-00-${Date.now()}@acme.example`;
	await page.goto('/en/request');
	await expect(page.getByTestId('request-none')).toBeVisible();

	// Posted as the form would have been, everything chosen.
	const answer = await page.evaluate(async (email) => {
		const body = new FormData();
		for (const [key, value] of Object.entries({
			email,
			name: 'Julie Moreau',
			company: 'Acme',
			everything: 'on'
		})) {
			body.set(key, value);
		}
		const response = await fetch('/en/request?/request', {
			method: 'POST',
			body,
			headers: { accept: 'application/json', 'x-sveltekit-action': 'true' }
		});
		return (await response.json()) as { type: string; status: number };
	}, email);
	expect(answer).toMatchObject({ type: 'failure', status: 409 });

	const databaseUrl = process.env.DATABASE_URL!;
	const { db, close } = createDb(databaseUrl);
	try {
		const rows = await db
			.select({ id: accessRequest.id })
			.from(accessRequest)
			.where(eq(accessRequest.submittedEmail, email));
		expect(rows).toHaveLength(0);
	} finally {
		await close();
	}
});

test('with nothing to request, a dead link offers sign-in and a person, not a new request', async ({
	page
}) => {
	const { db, close } = createDb(process.env.DATABASE_URL!);
	try {
		await withBranding(db, { contactEmail: 'trust@empty.example' }, async () => {
			await page.goto('/en/access/verify?token=none');
			await page.getByTestId('verify-confirm').click();
			await expect(page.getByTestId('verify-failed')).toBeVisible();
			await expect(page.getByTestId('verify-failed-resume')).toBeVisible();
			await expect(page.getByTestId('verify-failed-contact')).toContainText('trust@empty.example');
			await expect(page.getByTestId('verify-failed-new')).toHaveCount(0);
		});
	} finally {
		await close();
	}
});
