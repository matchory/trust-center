import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { submitRequest } from '../../src/lib/server/access/submit';
import { verifyRequest } from '../../src/lib/server/access/verify';
import { eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, requester } from '../../src/lib/server/db/schema';
import { seedGrant, seedRequester } from '../setup/fixtures';
import { createApiClientViaAdmin, gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { expectAccessible } from '../helpers/a11y';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
let waiting: { id: string };

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));

	// Seeded here: specs run in parallel on a database that starts empty. The domain matches no rule,
	// so the request stays pending.
	const email = `primitives-${randomUUID()}@nomatch-${Date.now()}.example`;
	const { requestId, magicLinkToken } = await submitRequest(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		justification: null,
		documentIds: [],
		tiers: ['request'],
		locale: 'en',
		origin: {}
	});

	const outcome = await verifyRequest(db, {
		token: magicLinkToken,
		ip: null,
		ua: null,
		locale: 'en'
	});

	if (!outcome.ok || outcome.status !== 'pending') {
		throw new Error(`fixture request is not pending — got ${JSON.stringify(outcome)}`);
	}

	waiting = { id: requestId };
});

const cleanups: (() => Promise<unknown>)[] = [];

test.afterAll(async () => {
	for (const cleanup of cleanups) await cleanup();
	await closeDb();
});

test.describe('with JavaScript disabled', () => {
	test.use({ javaScriptEnabled: false });

	test('a list page still renders its rows', async ({ page }) => {
		await signInAsAdmin(page);

		// The audit log, since signing in writes a row: any other list may be empty here.
		await page.goto('/en/admin/audit');

		await expect(page.getByRole('columnheader').first()).toBeVisible();
		await expect(page.getByTestId(/^audit-[0-9a-f-]{36}$/).first()).toBeVisible();
	});
});

test('a filter matching nothing keeps the header and says so', async ({ page }) => {
	await signInAsAdmin(page);

	await gotoAdmin(page, '/en/admin/labels?new');

	const key = `empty-${randomUUID().slice(0, 8)}`;
	await page.getByTestId('label-name').fill(key);
	await page.getByTestId('label-key').fill(key);
	await submitAndWait(page, 'label-create', '?/create');

	await gotoAdmin(page, '/en/admin/labels');
	// The row, not the search box, which renders whether or not the create landed.
	await expect(page.getByTestId(`label-row-${key}`)).toBeVisible();

	await page.getByTestId('label-row-search').fill('zzzzzz-no-such-entry');

	await expect(page.getByTestId('label-row-no-matches')).toBeVisible();
	await expect(page.getByRole('columnheader').first()).toBeVisible();
});

test('the states sheet 404s in a production build', async ({ page }) => {
	await signInAsAdmin(page);

	const response = await page.goto('/en/admin/_states');

	expect(response?.status()).toBe(404);
});

test('the top bar names where you are, and keeps the theme control', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants');

	const crumb = page.getByTestId('admin-breadcrumb');
	await expect(crumb).toContainText('Grants');
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveCount(0);

	await expect(page.getByTestId('theme-toggle')).toBeVisible();
	await expect(page.getByTestId('sign-out')).toBeVisible();
});

test('a detail route names its record in the breadcrumb', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, `/en/admin/requests/${waiting.id}`);

	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('E2E Person');
	await expect(page.getByTestId('admin-breadcrumb')).toContainText('Requests');
});

test('the Requests entry carries a count when something is waiting', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/requests');

	// The count is memoised for 5 s and loaded once per navigation, so only a reload clears a stale
	// zero.
	await expect(async () => {
		await page.reload();
		await expect(page.getByTestId('admin-nav-requests-count')).toBeVisible({ timeout: 1_000 });
	}).toPass({ timeout: 15_000 });
});

test('the grants table sheds two columns at a narrow viewport', async ({ page }) => {
	// With no grant the page draws the empty state and no table.
	const requesterId = await seedRequester(db);
	const grantId = await seedGrant(db, { requesterId });
	cleanups.push(async () => {
		await db.delete(accessGrant).where(eq(accessGrant.id, grantId));
		await db.delete(requester).where(eq(requester.id, requesterId));
	});

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants');

	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(page.getByRole('columnheader', { name: 'Company' })).toBeVisible();
	await expect(page.getByRole('columnheader', { name: 'Granted' })).toBeVisible();

	// 900: hidden below `lg`, still shown if the breakpoint slips to `md`.
	await page.setViewportSize({ width: 900, height: 900 });
	await expect(page.getByRole('columnheader', { name: 'Company' })).toBeHidden();
	await expect(page.getByRole('columnheader', { name: 'Granted' })).toBeHidden();

	await expect(page.getByRole('columnheader', { name: 'Status' })).toBeVisible();

	await expect(page.getByTestId('sign-out')).toBeHidden();
	await expect(page.getByTestId('staff-avatar')).toBeVisible();
	await expect(page.getByTestId('sign-out-narrow')).toBeVisible();

	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(page.getByTestId('sign-out')).toBeVisible();
	await expect(page.getByTestId('sign-out-narrow')).toBeHidden();
});

test('a wide table scrolls to its last column in German at 900px', async ({ page }) => {
	await signInAsAdmin(page);
	await page.setViewportSize({ width: 900, height: 900 });
	await gotoAdmin(page, '/de/admin/audit');

	// The chart above the log carries a table of its own, for screen readers.
	const table = page.locator('main :not(.sr-only) > table');
	const wrapper = table.locator('xpath=..');
	expect(await wrapper.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);

	// A wheel, not `scrollLeft`, which also moves an `overflow: hidden` box. Repeated: a wheel that
	// lands before the page settles scrolls nothing.
	await expect(async () => {
		await wrapper.hover();
		await page.mouse.wheel(2000, 0);
		expect(await wrapper.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
	}).toPass({ timeout: 10_000 });
});

test('a status badge stays on one line in German at 900px', async ({ page }) => {
	await signInAsAdmin(page);
	await page.setViewportSize({ width: 900, height: 900 });

	const { path } = await createApiClientViaAdmin(page, ['activity:read']);
	await gotoAdmin(page, path);
	await page.locator('summary[data-testid^="credential-revoke-"]').click();
	await page.locator('[data-testid^="credential-revoke-"][data-testid$="-confirm"]').click();
	await page.getByTestId('credentials-past').locator('summary').click();

	const badge = page.locator('[data-testid^="credential-state-"]').first();
	await expect(badge).toHaveText('Widerrufen');
	await expect(badge).toBeVisible();
	const box = await badge.boundingBox();
	// One line is about 24px, two are about 44.
	expect(box!.height).toBeLessThan(32);
});

test.describe('the portal primitives on the states sheet', { tag: '@states' }, () => {
	test.skip(!process.env.STATES_URL, 'the states sheet exists only on a dev server');
	test.use({ baseURL: process.env.STATES_URL });
	// In turn: Vite reloads every open page when it compiles a module, which aborts the other case.
	test.describe.configure({ mode: 'serial' });

	for (const colorScheme of ['light', 'dark'] as const) {
		test(`pass axe in ${colorScheme}`, async ({ page }) => {
			await page.emulateMedia({ colorScheme });
			await signInAsAdmin(page);
			await gotoAdmin(page, '/en/admin/_states');

			const section = page.getByTestId('states-portal');
			await expect(section).toBeVisible();
			await expectAccessible(page);

			if (process.env.SHOTS) {
				await section.screenshot({ path: `screenshots/portal-primitives-${colorScheme}.png` });
			}
		});
	}
});
