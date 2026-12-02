import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { cleanupPortal, seedPortal, type PortalSeed } from '../helpers/portal';
import { applyFixtureTheme, FIXTURE_THEME, resetTheme } from '../helpers/theme';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

const SECTIONS = ['documents', 'controls', 'subprocessors', 'faq', 'updates'] as const;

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
		await resetTheme(db);
	} finally {
		try {
			if (seed) await cleanupPortal(db, seed);
		} finally {
			await closeDb?.();
		}
	}
});

test.describe('default theme', () => {
	test('the navigation lists every section with content, in order, after the overview', async ({
		page
	}) => {
		await page.goto('/en');
		const nav = page.getByRole('navigation', { name: 'Sections' });
		await expect(nav.getByRole('link')).toHaveText([
			'Overview',
			'Documents',
			'Security controls',
			'Subprocessors',
			'Questions',
			'Updates'
		]);
		for (const section of SECTIONS) {
			await expect(nav.getByTestId(`nav-${section}`)).toHaveAttribute('href', `/en/${section}`);
		}
	});

	test('marks the current page, and the overview only on the home page', async ({ page }) => {
		await page.goto('/en');
		await expect(page.getByTestId('nav-overview')).toHaveAttribute('aria-current', 'page');

		await page.goto('/en/documents');
		await expect(page.getByTestId('nav-documents')).toHaveAttribute('aria-current', 'page');
		await expect(page.getByTestId('nav-overview')).not.toHaveAttribute('aria-current', /.*/);
	});

	test('names the sections in German under /de', async ({ page }) => {
		await page.goto('/de');
		await expect(page.getByRole('navigation', { name: 'Bereiche' }).getByRole('link')).toHaveText([
			'Übersicht',
			'Dokumente',
			'Sicherheitsmaßnahmen',
			'Unterauftragsverarbeiter',
			'Fragen',
			'Neuigkeiten'
		]);
		await expect(page.getByTestId('header-request-access')).toHaveText('Zugang anfragen');
	});

	test('the header leads to the request form', async ({ page }) => {
		await page.goto('/en/faq');
		await expect(page.getByTestId('header-request-access')).toHaveAttribute('href', '/en/request');
		await expect(page.getByTestId('header-request-access')).toHaveText('Request access');
	});

	test('the footer offers subscribing and carries no staff links', async ({ page }) => {
		await page.goto('/en');
		await expect(page.getByTestId('footer-subscribe')).toBeVisible();
		await expect(page.getByTestId('footer-subscribe')).toHaveAttribute('href', '/en/subscribe');
		await expect(page.getByTestId('sign-in')).toHaveCount(0);
		await expect(page.getByTestId('admin-link-label')).toHaveCount(0);
		await expect(page.locator('a[href*="/admin"], a[href*="/auth/"]')).toHaveCount(0);
		// No security contact is configured by default, so neither entry exists.
		await expect(page.getByTestId('footer-security')).toHaveCount(0);
		await expect(page.getByTestId('footer-status')).toHaveCount(0);
	});

	test('print hides the navigation, the buttons and the footer links', async ({ page }) => {
		await page.goto('/en');
		await expect(page.getByTestId('header-request-access')).toBeVisible();

		await page.emulateMedia({ media: 'print' });
		await expect(page.getByTestId('header-request-access')).toBeHidden();
		await expect(page.getByRole('navigation', { name: 'Sections' })).toBeHidden();
		await expect(page.getByTestId('footer-subscribe')).toBeHidden();
		// The page itself still prints.
		await expect(page.getByTestId('certifications')).toBeVisible();
	});
});

test.describe('fixture theme', () => {
	test.beforeAll(async () => {
		await applyFixtureTheme(db);
	});

	test.afterAll(async () => {
		await resetTheme(db);
	});

	test('the footer links the security contact and the status page', async ({ page }) => {
		await page.goto('/en');
		await expect(page.getByTestId('footer-security')).toHaveText('Report a vulnerability');
		await expect(page.getByTestId('footer-security')).toHaveAttribute(
			'href',
			`mailto:${FIXTURE_THEME.securityContactEmail}`
		);
		await expect(page.getByTestId('footer-status')).toHaveText('Service status');
		await expect(page.getByTestId('footer-status')).toHaveAttribute(
			'href',
			FIXTURE_THEME.statusPageUrl
		);
	});

	test('the header swaps to the dark-ground logo in dark mode, without script', async ({
		page
	}) => {
		await page.emulateMedia({ colorScheme: 'dark' });
		await page.goto('/en');
		const logo = page.getByTestId('header-logo');
		await expect(logo).toHaveAccessibleName(FIXTURE_THEME.organizationName);
		await expect
			.poll(() => logo.evaluate((image: HTMLImageElement) => image.currentSrc))
			.toMatch(/\/api\/branding\/logo-dark$/);

		await page.emulateMedia({ colorScheme: 'light' });
		await expect
			.poll(() => logo.evaluate((image: HTMLImageElement) => image.currentSrc))
			.toMatch(/\/api\/branding\/logo$/);
	});

	test('the footer shows the dark-ground logo', async ({ page }) => {
		await page.goto('/en');
		await expect(page.getByTestId('footer-logo')).toHaveAttribute('src', '/api/branding/logo-dark');
	});
});

// Not a test: a look at the shell, run on demand with SHOTS=1 and compared by eye
// against docs/design/portal/P1-home.png. `screenshots/` is git-ignored.
test.describe('screenshots', () => {
	test.skip(!process.env.SHOTS, 'set SHOTS=1 to capture');

	for (const theme of ['default', 'fixture'] as const) {
		test(`the shell under the ${theme} theme`, async ({ page }) => {
			if (theme === 'fixture') await applyFixtureTheme(db);
			try {
				for (const scheme of ['light', 'dark'] as const) {
					for (const [width, height] of [
						[1440, 900],
						[390, 844]
					] as const) {
						await page.setViewportSize({ width, height });
						await page.emulateMedia({ colorScheme: scheme });
						await page.goto('/en');
						await expect(page.getByTestId('certifications')).toBeVisible();
						await page.evaluate(async () => {
							await document.fonts.ready;
						});
						await page.screenshot({
							path: `screenshots/portal/shell-${theme}-${scheme}-${width}.png`,
							fullPage: true
						});
					}
				}
			} finally {
				if (theme === 'fixture') await resetTheme(db);
			}
		});
	}
});
