import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	document as documentTable,
	subscription,
	subscriptionTopic
} from '../../src/lib/server/db/schema';
import { expectAccessible } from '../helpers/a11y';
import { cleanupAccess, seedAccess, signInAs, type AccessSeed } from '../helpers/access';
import { signInAsAdmin } from '../helpers/admin';
import { cleanupPortal, seedPortal, type PortalSeed } from '../helpers/portal';
import { applyFixtureTheme, FIXTURE_THEME, resetTheme, withBranding } from '../helpers/theme';
import { seedManageToken } from '../helpers/db';
import { newStorageKey } from '../../src/lib/server/storage/local';
import { storage } from '../helpers/theme';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

const SECTIONS = ['documents', 'controls', 'subprocessors', 'faq', 'updates'] as const;

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
let seed: PortalSeed | undefined;

test.describe.configure({ mode: 'serial' });

const NOWHERE = '/en/this-page-does-not-exist';

/**
 * The designed answer for an address no route matches: a 404, the root error
 * page rather than SvelteKit's bare default, no cookie, and a way back.
 */
async function expectDesignedNotFound(page: Page, path: string) {
	const response = await page.goto(path);
	expect(response?.status()).toBe(404);
	await expect(page.getByTestId('root-error')).toBeVisible();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
	// A 404 is never stored as the page a shared cache hands the next visitor.
	expect(response?.headers()['cache-control']).toBe('no-store');
	expect(await page.context().cookies()).toHaveLength(0);
}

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
			'FAQ',
			'Updates'
		]);
		for (const section of SECTIONS) {
			await expect(nav.getByTestId(`nav-${section}`)).toHaveAttribute('href', `/en/${section}`);
		}
	});

	// Below 900px the navigation is a drawer, as the console's is (owner's
	// ruling over spec §6.1's "no menu button"): one header row with the name,
	// the main action and the menu button, and every section a link in the
	// drawer.
	test('at 390px the header is one row and the drawer carries every section', async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto('/de/faq');

		// The header's own links are folded away; the row holds three things.
		await expect(page.getByTestId('nav-overview')).toBeHidden();
		const menu = page.getByTestId('portal-menu');
		await expect(menu).toBeVisible();
		const tops = await Promise.all(
			[
				page.getByRole('banner').getByRole('link').first(),
				page.getByTestId('header-request-access'),
				menu
			].map(async (item) => (await item.boundingBox())!)
		);
		const centres = tops.map((box) => Math.round(box.y + box.height / 2));
		expect(Math.max(...centres) - Math.min(...centres), `centres ${centres}`).toBeLessThanOrEqual(
			4
		);
		expect((await page.getByRole('banner').boundingBox())!.height).toBeLessThanOrEqual(72);
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth <= document.documentElement.clientWidth
			)
		).toBe(true);

		await menu.click();
		const drawer = page.getByTestId('portal-drawer');
		await expect(drawer).toBeVisible();
		const nav = drawer.getByRole('navigation', { name: 'Bereiche' });
		await expect(nav.getByRole('link')).toHaveText([
			'Übersicht',
			'Dokumente',
			'Sicherheitsmaßnahmen',
			'Unterauftragsverarbeiter',
			'Häufige Fragen',
			'Neuigkeiten',
			'Ihre Dokumente'
		]);
		await expect(nav.getByRole('link', { name: 'Häufige Fragen' })).toHaveAttribute(
			'aria-current',
			'page'
		);
		// The language switch moved in with the links.
		await expect(drawer.getByRole('navigation', { name: 'Sprache' })).toBeVisible();

		// Escape closes it and hands focus back to the button that opened it.
		await page.keyboard.press('Escape');
		await expect(drawer).toBeHidden();
		await expect(menu).toBeFocused();

		// A link closes it on its way to the next page.
		await menu.click();
		await nav.getByRole('link', { name: 'Neuigkeiten' }).click();
		await expect(page).toHaveURL(/\/de\/updates$/);
		await expect(drawer).toBeHidden();
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Neuigkeiten');
		// Closed before the router moved focus, so focus is not handed back to
		// the menu button on the new page.
		await expect(menu).not.toBeFocused();

		// The language switch in the drawer closes it the same way.
		await menu.click();
		await drawer.getByRole('link', { name: 'English' }).click();
		await expect(page).toHaveURL(/\/en\/updates$/);
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Updates');
		await expect(drawer).toBeHidden();
		await expect(menu).not.toBeFocused();
	});

	test('the page behind the open drawer does not scroll', async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto('/en');
		const root = page.locator('html');
		await page.getByTestId('portal-menu').click();
		await expect(page.getByTestId('portal-drawer')).toBeVisible();
		await expect(root).toHaveCSS('overflow', 'hidden');
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('portal-drawer')).toBeHidden();
		await expect(root).toHaveCSS('overflow', 'visible');
	});

	test('a menu fragment left from before hydration is cleared, folding the links', async ({
		page
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto('/en#portal-menu');
		await expect(page).toHaveURL(/\/en$/);
		await expect(page.getByTestId('nav-faq')).toBeHidden();
	});

	test('a wide logo leaves the action and the menu on the 390px row', async ({ page }) => {
		const store = storage();
		const key = newStorageKey();
		await store.put(
			key,
			new TextEncoder().encode(
				'<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="40" viewBox="0 0 1200 40"><rect width="1200" height="40" fill="#123"/></svg>'
			)
		);
		try {
			await withBranding(
				db,
				{ logoStorageKey: key, logoContentType: 'image/svg+xml' },
				async () => {
					await page.setViewportSize({ width: 390, height: 844 });
					await page.goto('/en');
					await expect(page.getByTestId('header-logo')).toBeVisible();
					await expect(page.getByTestId('portal-menu')).toBeInViewport({ ratio: 1 });
					await expect(page.getByTestId('header-request-access')).toBeInViewport({ ratio: 1 });
					expect(
						await page.evaluate(
							() => document.documentElement.scrollWidth <= document.documentElement.clientWidth
						)
					).toBe(true);
				}
			);
		} finally {
			await store.delete(key);
		}
	});

	test('at 1280px there is no menu button and the drawer never opens', async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.goto('/en');
		await expect(page.getByTestId('nav-overview')).toBeVisible();
		await expect(page.getByTestId('portal-menu')).toBeHidden();
	});

	test('the header links every visitor to their documents, cookie-free', async ({ page }) => {
		const response = await page.goto('/en/faq');
		await expect(page.getByTestId('header-your-documents')).toHaveAttribute('href', '/en/access');
		await expect(page.getByTestId('header-your-documents')).toHaveText('Your documents');
		expect(response?.headers()['set-cookie']).toBeUndefined();
		// A stranger following it is sent to sign in, not shown an error.
		await page.getByTestId('header-your-documents').click();
		await expect(page).toHaveURL(/\/en\/request\?resume=1/);
	});

	test('"Your documents" appears once a gated document is published', async ({ page }) => {
		const gated = [seed!.documents.request.id, seed!.documents.nda.id];
		const setStatus = (status: 'draft' | 'published') =>
			db.update(documentTable).set({ status }).where(inArray(documentTable.id, gated));
		await setStatus('draft');
		try {
			await page.goto('/en');
			// The header has arrived, so the absence below is the link's.
			await expect(page.getByTestId('nav-overview')).toBeVisible();
			await expect(page.getByTestId('header-your-documents')).toHaveCount(0);

			await setStatus('published');
			await page.reload();
			await expect(page.getByTestId('header-your-documents')).toBeVisible();
			await expect(page.getByTestId('header-your-documents')).toHaveAttribute('href', '/en/access');
		} finally {
			await setStatus('published');
		}
	});

	test('the language switch keeps the query', async ({ page }) => {
		await page.goto('/en/documents?access=public');
		await expect(page.getByTestId('locale-switch-de')).toHaveAttribute(
			'href',
			'/de/documents?access=public'
		);
		await page.goto('/en/search?q=iso');
		await page.getByTestId('locale-switch-de').click();
		await expect(page).toHaveURL(/\/de\/search\?q=iso$/);
		await expect(page.getByTestId('search-input')).toHaveValue('iso');
	});

	test('at 1280px the navigation sits beside the name and does not scroll', async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.goto('/en');
		const nav = page.getByRole('navigation', { name: 'Sections' });
		expect(await nav.evaluate((el) => getComputedStyle(el).overflowX)).toBe('visible');
		await expect(nav.getByTestId('nav-updates')).toBeInViewport({ ratio: 1 });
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
			'Häufige Fragen',
			'Neuigkeiten'
		]);
		await expect(page.getByTestId('header-request-access')).toHaveText('Zugang anfragen');
	});

	test('names each language in its own language, marked as such', async ({ page }) => {
		await page.goto('/en');
		await expect(page.getByTestId('locale-switch-de')).toHaveText('Deutsch');
		await expect(page.getByTestId('locale-switch-de')).toHaveAttribute('lang', 'de');
		await expect(page.getByTestId('locale-switch-en')).toHaveAttribute('lang', 'en');
	});

	test('the header keeps its height and its right edge with and without the request button', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		const measure = async (path: string) => {
			await page.goto(path);
			return page.evaluate(() => {
				const row = document.querySelector('header > div')!;
				const inner =
					row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
				const drawn = [...row.querySelectorAll('a, button')].filter((el) => el.checkVisibility());
				const right = Math.max(...drawn.map((el) => el.getBoundingClientRect().right));
				return { height: row.getBoundingClientRect().height, short: Math.round(inner - right) };
			});
		};
		const withButton = await measure('/de/documents');
		expect(withButton.short).toBe(0);
		expect(await measure('/de/request')).toEqual(withButton);
	});

	test('at 390px a German name breaks between its words, not inside them', async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await withBranding(db, { organizationName: 'Müllermann Logistik' }, async () => {
			await page.goto('/de');
			const name = page.locator('header').getByText('Müllermann Logistik');
			const lines = await name.evaluate((el) => {
				const range = document.createRange();
				range.selectNodeContents(el);
				return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
			});
			expect(lines).toBeLessThanOrEqual(2);
		});
	});

	test('the header leads to the request form', async ({ page }) => {
		await page.goto('/en/faq');
		await expect(page.getByTestId('header-request-access')).toHaveAttribute('href', '/en/request');
		await expect(page.getByTestId('header-request-access')).toHaveText('Request access');
	});

	test('the header does not offer a request inside the request flow', async ({ page }) => {
		for (const path of ['/en/request', '/en/access/verify?token=none']) {
			await page.goto(path);
			// The header has arrived, so the absence below is the page's.
			await expect(page.getByTestId('nav-overview')).toBeVisible();
			await expect(page.getByTestId('header-request-access'), path).toHaveCount(0);
		}

		await page.goto('/en');
		await expect(page.getByTestId('nav-overview')).toBeVisible();
		await expect(page.getByTestId('header-request-access')).toBeVisible();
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

	test('an address that matches nothing gets a designed page with the way back', async ({
		page
	}) => {
		await expectDesignedNotFound(page, NOWHERE);
		await expect(page.locator('header').getByRole('link').first()).toHaveText('Trust Center');
		await page.getByTestId('root-error-back').click();
		await expect(page).toHaveURL(/\/en$/);
		await expect(page.getByTestId('nav-overview')).toBeVisible();
	});

	test('the designed 404 is accessible in both schemes', async ({ page }) => {
		for (const scheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			await expectDesignedNotFound(page, NOWHERE);
			await expectAccessible(page);
		}
	});

	test('an unprefixed unknown address is given a locale first, then the same 404', async ({
		page
	}) => {
		// The browser asks for German (playwright.config.ts), so that is the prefix.
		const response = await page.goto('/this-page-does-not-exist');
		expect(response?.status()).toBe(404);
		await expect(page).toHaveURL(/\/de\/this-page-does-not-exist$/);
		await expect(page.getByTestId('root-error')).toBeVisible();
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Seite nicht gefunden');
	});

	test('an unknown address under the console shows the same neutral page, signed out or in', async ({
		page
	}) => {
		await expectDesignedNotFound(page, '/en/admin/this-page-does-not-exist');
		// Nothing of the console: no navigation, no link into it.
		await expect(page.locator('[data-testid^="admin-nav-"]')).toHaveCount(0);
		await expect(page.locator('a[href*="/admin"]')).toHaveCount(0);

		await signInAsAdmin(page);
		const response = await page.goto('/en/admin/this-page-does-not-exist');
		expect(response?.status()).toBe(404);
		await expect(page.getByTestId('root-error')).toBeVisible();
		await expect(page.locator('[data-testid^="admin-nav-"]')).toHaveCount(0);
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

test.describe('without script, at 390px', () => {
	test.use({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });

	test('the menu is a link that unfolds the sections under the header', async ({ page }) => {
		await page.goto('/en');
		const menu = page.getByTestId('portal-menu');
		await expect(menu).toHaveAttribute('href', '#portal-menu');
		await expect(page.getByTestId('nav-faq')).toBeHidden();
		await menu.click();
		await expect(page.getByTestId('nav-faq')).toBeVisible();
		await expect(page.getByTestId('locale-switch-de')).toBeVisible();
		await page.getByTestId('nav-faq').click();
		await expect(page).toHaveURL(/\/en\/faq$/);
	});
});

test.describe('without script, at 1280px', () => {
	test.use({ viewport: { width: 1280, height: 800 }, javaScriptEnabled: false });

	test('the menu fragment does not unfold the wide header', async ({ page }) => {
		await page.goto('/en#portal-menu');
		await expect(page.getByTestId('nav-faq')).toBeVisible();
		expect(await page.locator('#portal-menu').evaluate((el) => getComputedStyle(el).display)).toBe(
			'contents'
		);
	});
});

test.describe('portal polish', () => {
	test('the staff bar is one slim line at 390px', async ({ page }) => {
		await signInAsAdmin(page);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto('/de');
		const bar = page.getByTestId('staff-bar');
		await expect(bar).toBeVisible();
		await expect(page.getByTestId('staff-bar-console')).toBeInViewport({ ratio: 1 });
		expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(34);
	});

	test('fields are 16px, and fields and buttons share one height', async ({ page }) => {
		await page.goto('/en/request');
		const email = page.getByTestId('request-email');
		await expect(email).toBeVisible();
		expect(await email.evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px');
		const heights = await Promise.all(
			[email, page.getByTestId('request-submit')].map(
				async (item) => (await item.boundingBox())!.height
			)
		);
		expect(heights).toEqual([44, 44]);

		await page.goto('/en/search');
		const search = page.getByTestId('search-input');
		expect(await search.evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px');
		expect((await search.boundingBox())!.height).toBe(44);
		expect((await page.getByTestId('search-submit').boundingBox())!.height).toBe(44);
		expect((await page.getByTestId('header-request-access').boundingBox())!.height).toBe(44);
	});

	test('the search page names its field once on screen, and in full to a screen reader', async ({
		page
	}) => {
		await page.goto('/en/search');
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Search');
		await expect(page.getByTestId('search-input')).toHaveAccessibleName('Search the Trust Center');
		await expect(page.getByText('Search the Trust Center', { exact: true })).toHaveClass(/sr-only/);
	});

	test('registers align their status columns, offer no hover, and are tab stops only when they scroll', async ({
		page
	}) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto('/en/controls');
		const regions = page.getByRole('region');
		await expect(regions).toHaveCount(seed!.controlGroups.length);
		// Rendered focusable, then measured: none of these scrolls at 1280px.
		for (const region of await regions.all()) {
			await expect(region).not.toHaveAttribute('tabindex');
		}
		const xs = await page
			.getByRole('columnheader', { name: 'Status' })
			.evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().left)));
		expect(new Set(xs).size, `status columns at ${xs.join(', ')}`).toBe(1);

		const row = page.getByTestId(`control-${seed!.controlGroups[0]!.controls[0]!.slug}`);
		await row.hover();
		expect(await row.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
			'rgba(0, 0, 0, 0)'
		);
	});

	test('a register that scrolls stays a tab stop after hydration', async ({ page }) => {
		// The German group names and status words are wider than a 320px column.
		await page.setViewportSize({ width: 320, height: 800 });
		await page.goto('/de/controls');
		// Hydrated: the menu link has become the drawer's button, so the
		// registers have been measured.
		await expect(page.getByTestId('portal-menu')).toHaveJSProperty('tagName', 'BUTTON');
		const region = page
			.getByTestId(`control-group-${seed!.controlGroups[0]!.slug}`)
			.getByRole('region');
		expect(await region.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
		await expect(region).toHaveAttribute('tabindex', '0');
	});

	test('a home control group leads to its table on the controls page', async ({ page }) => {
		const group = seed!.controlGroups[0]!;
		await page.goto('/en');
		await page.getByTestId(`home-control-group-${group.slug}`).click();
		await expect(page).toHaveURL(new RegExp(`/en/controls#group-${group.slug}$`));
		await expect(page.getByTestId(`control-group-${group.slug}`)).toBeInViewport();
	});

	test('the documents page explains gated documents and offers the public pack', async ({
		page
	}) => {
		await page.goto('/en/documents');
		await expect(page.getByTestId('documents-lead')).toHaveText(
			'Public documents download straight away. The others are shared on request: you ask for access, and if it is granted, you find them under “Your documents”. Some also ask you to accept an agreement first.'
		);
		const pack = page.getByTestId('documents-public-pack');
		const downloading = page.waitForEvent('download');
		await pack.click();
		expect((await downloading).suggestedFilename()).toMatch(/\.zip$/);
	});

	test('the stand panel prints what each certification covers', async ({ page }) => {
		await page.goto('/en');
		await expect(
			page.getByTestId(`certification-scope-${seed!.certifications[0]!.slug}`)
		).toHaveText(
			'Scope: Information security management for the logistics platform and its operations.'
		);
	});

	test('the subscription language is a drawn select sized to its content', async ({ page }) => {
		const manageToken = `shell-select-${randomUUID()}`;
		const [row] = await db
			.insert(subscription)
			.values({
				email: `shell-${randomUUID()}@example.test`,
				locale: 'en',
				confirmedAt: new Date(),
				lastNotifiedAt: new Date()
			})
			.returning({ id: subscription.id });
		await db.insert(subscriptionTopic).values({ subscriptionId: row!.id, topic: 'document' });
		await seedManageToken(db, row!.id, manageToken);
		try {
			await page.setViewportSize({ width: 1280, height: 900 });
			await page.goto(`/en/subscribe/manage?token=${manageToken}`);
			const select = page.getByTestId('manage-locale');
			await expect(select).toBeVisible();
			expect(await select.evaluate((el) => getComputedStyle(el).appearance)).toBe('none');
			expect((await select.boundingBox())!.width).toBeLessThan(320);
			expect((await select.boundingBox())!.height).toBe(44);
		} finally {
			await db.delete(subscription).where(eq(subscription.id, row!.id));
		}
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
			.toMatch(/\/api\/branding\/logo-dark\?v=[0-9a-f]{12}$/);

		await page.emulateMedia({ colorScheme: 'light' });
		await expect
			.poll(() => logo.evaluate((image: HTMLImageElement) => image.currentSrc))
			.toMatch(/\/api\/branding\/logo\?v=[0-9a-f]{12}$/);
	});

	test('the footer opens no external link with a referrer or an opener', async ({ page }) => {
		await withBranding(
			db,
			{
				imprintUrl: 'https://nordwind.example/imprint',
				privacyUrl: 'https://nordwind.example/privacy',
				vulnerabilityPolicyUrl: 'https://nordwind.example/security-policy'
			},
			async () => {
				await page.goto('/en');
				const footer = page.getByTestId('portal-footer');
				const external = [
					footer.getByRole('link', { name: 'Imprint' }),
					footer.getByRole('link', { name: 'Privacy' }),
					page.getByTestId('footer-security'),
					page.getByTestId('footer-status')
				];
				for (const link of external) {
					await expect(link).toHaveAttribute('href', /^https:\/\//);
					await expect(link).toHaveAttribute('rel', /(^|\s)noreferrer(\s|$)/);
					await expect(link).toHaveAttribute('rel', /(^|\s)noopener(\s|$)/);
				}
			}
		);
	});

	test('the theme files and security.txt set no cookie', async ({ request }) => {
		// Here rather than in security.spec.ts's list, which asserts a 200: these
		// routes only answer once a theme and a security contact exist.
		for (const path of [
			'/api/branding/font/400',
			'/api/branding/logo',
			'/api/branding/logo-dark',
			'/.well-known/security.txt',
			'/branding.css'
		]) {
			const response = await request.get(path, { maxRedirects: 0 });
			expect(response.status(), `${path} must answer`).toBe(200);
			expect(response.headers()['set-cookie'], `${path} must set no cookie`).toBeUndefined();
		}
		expect((await request.storageState()).cookies).toHaveLength(0);
	});

	test('every portal page loads only same-origin resources, the theme files included', async ({
		page,
		context,
		baseURL
	}) => {
		const origin = new URL(baseURL!).origin;
		const seen: string[] = [];
		page.on('request', (request) => seen.push(request.url()));

		// A gated page and a token page too: both render the theme, and the gated
		// one is the only page that holds a visitor's documents.
		const holder: AccessSeed = await seedAccess(db, { ready: 2, waiting: 0 });
		const manageToken = `shell-manage-${randomUUID()}`;
		const [row] = await db
			.insert(subscription)
			.values({
				email: `shell-${randomUUID()}@example.test`,
				locale: 'en',
				confirmedAt: new Date(),
				lastNotifiedAt: new Date()
			})
			.returning({ id: subscription.id });
		await db.insert(subscriptionTopic).values({ subscriptionId: row!.id, topic: 'document' });
		await seedManageToken(db, row!.id, manageToken);

		try {
			for (const [path, status] of [
				['/en', 200],
				['/en/documents', 200],
				['/en/controls', 200],
				['/en/subprocessors', 200],
				['/en/faq', 200],
				['/en/updates', 200],
				['/en/subscribe', 200],
				[`/en/subscribe/manage?token=${manageToken}`, 200],
				['/en/search?q=iso', 200],
				['/en/request', 200],
				['/en/access/verify?token=x', 200],
				['/de', 200],
				[NOWHERE, 404]
			] as const) {
				const response = await page.goto(path);
				expect(response?.status(), `${path} must answer ${status}`).toBe(status);
				await page.waitForLoadState('networkidle');
			}

			await signInAs(db, context, holder.requesterId, 'en');
			const gated = await page.goto('/en/access');
			expect(gated?.status()).toBe(200);
			await expect(page.getByTestId('access-download-all')).toBeVisible();
			await page.waitForLoadState('networkidle');
		} finally {
			await db.delete(subscription).where(eq(subscription.id, row!.id));
			await cleanupAccess(db, holder);
		}

		// The theme really was loaded, or "nothing foreign" would prove little.
		expect(seen.some((url) => url.startsWith(`${origin}/api/branding/font/`))).toBe(true);
		expect(seen.some((url) => url.startsWith(`${origin}/api/branding/logo`))).toBe(true);
		// data: and blob: are the page's own bytes, not a third party.
		const foreign = seen.filter((url) => {
			const parsed = new URL(url);
			return !['data:', 'blob:'].includes(parsed.protocol) && parsed.origin !== origin;
		});
		expect(foreign).toEqual([]);
	});

	test('the designed 404 carries the theme and stays accessible', async ({ page }) => {
		for (const scheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			await expectDesignedNotFound(page, NOWHERE);
			await expect(page.getByTestId('header-logo')).toHaveAccessibleName(
				FIXTURE_THEME.organizationName
			);
			expect(
				await page.getByTestId('root-error').evaluate((el) => getComputedStyle(el).fontFamily)
			).toMatch(/^"?Operator"?,/);
			await expectAccessible(page);
		}
	});

	test('the footer shows the dark-ground logo', async ({ page }) => {
		await page.goto('/en');
		await expect(page.getByTestId('footer-logo')).toHaveAttribute(
			'src',
			/^\/api\/branding\/logo-dark\?v=[0-9a-f]{12}$/
		);
	});
});

test.describe('an operator with only a light-ground logo', () => {
	test('in dark mode the logo sits on a light chip, and the page stays accessible', async ({
		page
	}) => {
		await applyFixtureTheme(db, { darkLogo: false });
		try {
			await page.emulateMedia({ colorScheme: 'dark' });
			await page.goto('/en');
			const header = page.getByTestId('header-logo');
			await expect(header).toHaveAccessibleName(FIXTURE_THEME.organizationName);
			// No dark-ground source to swap to: the light logo is what is drawn.
			await expect
				.poll(() => header.evaluate((image: HTMLImageElement) => image.currentSrc))
				.toMatch(/\/api\/branding\/logo\?v=[0-9a-f]{12}$/);
			await expect(page.getByTestId('footer-logo')).toHaveAttribute(
				'src',
				/^\/api\/branding\/logo\?v=[0-9a-f]{12}$/
			);

			const [lightPanel, darkCanvas] = await page.evaluate(() => {
				const shell = document.querySelector('.portal-shell')!;
				const probe = document.createElement('div');
				shell.append(probe);
				probe.style.backgroundColor = 'var(--ui-light-panel)';
				const light = getComputedStyle(probe).backgroundColor;
				probe.style.backgroundColor = 'var(--ui-dark-canvas)';
				const dark = getComputedStyle(probe).backgroundColor;
				probe.remove();
				return [light, dark];
			});
			// The page really is dark, or a light chip would prove nothing.
			expect(
				await page.locator('.portal-shell').evaluate((el) => getComputedStyle(el).backgroundColor)
			).toBe(darkCanvas);
			for (const logo of [header, page.getByTestId('footer-logo')]) {
				expect(await logo.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(lightPanel);
			}

			await expectAccessible(page);
		} finally {
			await resetTheme(db);
		}
	});
});

test.describe('security.txt', () => {
	test('is a 404 while no security contact is set', async ({ page, request }) => {
		await page.goto('/en');
		// The portal has rendered, so the 404 below is the file's, not an outage.
		await expect(page.getByTestId('footer-subscribe')).toBeVisible();

		const response = await request.get('/.well-known/security.txt', { maxRedirects: 0 });
		expect(response.status()).toBe(404);
		expect(response.headers()['set-cookie']).toBeUndefined();
	});

	test('is served unprefixed, as plain text, with no cookie, once a contact is set', async ({
		page,
		request,
		baseURL
	}) => {
		const policy = 'https://nordwind.example/security-policy';
		await withBranding(
			db,
			{ securityContactEmail: 'security@nordwind.example', vulnerabilityPolicyUrl: policy },
			async () => {
				const response = await request.get('/.well-known/security.txt', { maxRedirects: 0 });
				expect(response.status()).toBe(200);
				expect(response.headers()['content-type']).toBe('text/plain; charset=utf-8');
				expect(response.headers()['x-content-type-options']).toBe('nosniff');
				expect(response.headers()['cache-control']).toBe(
					'public, max-age=0, s-maxage=300, must-revalidate'
				);
				expect(response.headers()['set-cookie']).toBeUndefined();

				const lines = (await response.text()).split('\n');
				expect(lines.slice(0, 4)).toEqual([
					'Contact: mailto:security@nordwind.example',
					`Policy: ${policy}`,
					expect.stringMatching(/^Preferred-Languages: \w{2}(, \w{2})*$/),
					`Canonical: ${baseURL}/.well-known/security.txt`
				]);
				expect(lines[4]).toMatch(/^Expires: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
				expect(lines[5]).toBe('');
				expect(lines).toHaveLength(6);

				await page.goto('/en');
				await expect(page.getByTestId('footer-security')).toHaveAttribute('href', policy);
			}
		);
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
