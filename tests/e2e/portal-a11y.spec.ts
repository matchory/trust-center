import { eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { certification } from '../../src/lib/server/db/schema';
import { expectAccessible } from '../helpers/a11y';
import { cleanupPortal, seedPortal, type PortalSeed } from '../helpers/portal';
import { applyFixtureTheme, resetTheme } from '../helpers/theme';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

const SCHEMES = ['light', 'dark'] as const;

let db: Db;
let closeDb: () => Promise<void>;
let seed: PortalSeed;

// The branding setting is global, so the whole file runs in one worker, in
// order: the default-theme cases first, then the fixture theme, which is reset
// whether or not they pass.
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	// A home page with something on it: an empty one passes axe trivially.
	seed = await seedPortal(db);
});

test.afterAll(async () => {
	await resetTheme(db);
	await cleanupPortal(db, seed);
	await closeDb();
});

test.describe('home page, default theme', () => {
	for (const scheme of SCHEMES) {
		test(`has no accessibility violations in ${scheme} mode`, async ({ page }) => {
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto('/en');
			await expect(page.getByTestId('certifications')).toBeVisible();
			await expectAccessible(page);
		});
	}
});

test.describe('home page, fixture theme', () => {
	test.beforeAll(async () => {
		await applyFixtureTheme(db);
	});

	for (const scheme of SCHEMES) {
		test(`has no accessibility violations in ${scheme} mode`, async ({ page }) => {
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto('/en');
			await expect(page.getByTestId('certifications')).toBeVisible();
			await expectAccessible(page);
		});
	}

	test('the theme is served: stylesheet, typeface and seeded content', async ({
		page,
		request
	}) => {
		const css = await (await request.get('/branding.css')).text();
		expect(css).toContain('Operator');
		expect(css).toContain('@font-face');

		const font = await request.get('/api/branding/font/400');
		expect(font.status()).toBe(200);
		expect(font.headers()['content-type']).toBe('font/woff2');

		await page.goto('/en');
		await expect(page.getByTestId(`certification-${seed.certifications[0]!.slug}`)).toBeVisible();
	});

	test('resetTheme takes the typeface away again', async ({ request }) => {
		await resetTheme(db);
		const css = await (await request.get('/branding.css')).text();
		expect(css).not.toContain('@font-face');
	});
});

test('cleanupPortal removes every row seedPortal wrote', async () => {
	// A seed of its own, so the shared one stays available to the cases above
	// regardless of how Playwright orders a retry.
	const own = await seedPortal(db, { documents: 2 });
	expect(own.extraDocuments).toHaveLength(2);
	const ids = own.certifications.map((item) => item.id);

	const count = async () =>
		(
			await db
				.select({ id: certification.id })
				.from(certification)
				.where(inArray(certification.id, ids))
		).length;
	expect(await count()).toBe(2);

	await cleanupPortal(db, own);
	expect(await count()).toBe(0);
	// Not unused: proves the other seed's rows survived a neighbouring cleanup.
	expect(
		await db
			.select({ id: certification.id })
			.from(certification)
			.where(eq(certification.id, seed.certifications[0]!.id))
	).toHaveLength(1);
});
