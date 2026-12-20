import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { documentCategory } from '../../src/lib/server/db/schema';
import {
	createCategory,
	createDocument,
	setCategoryTranslation,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set — see .env.example');

let db: Db;
let closeDb: (() => Promise<void>) | undefined;

// An empty section answers 404 (portal design spec §6.1), so the documents page
// these cases read needs a published document of their own rather than one
// another spec happened to leave. Deleting the category cascades to it.
test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	const categoryId = await createCategory(db, { slug: 'seo-fixture', position: 99 });
	await setCategoryTranslation(db, categoryId, 'de', { name: 'SEO-Fixture' });
	const id = await createDocument(db, { slug: 'seo-fixture', categoryId, tier: 'public' });
	await setDocumentTranslation(db, id, 'de', { title: 'SEO-Fixture', summary: null });
	await updateDocument(db, id, { status: 'published' });
});

test.afterAll(async () => {
	try {
		await db.delete(documentCategory).where(eq(documentCategory.slug, 'seo-fixture'));
	} finally {
		await closeDb?.();
	}
});

test('every portal page carries a canonical URL and one alternate per locale', async ({ page }) => {
	await page.goto('/de/documents');

	await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/de\/documents$/);
	await expect(page.locator('link[rel="alternate"][hreflang="de"]')).toHaveAttribute(
		'href',
		/\/de\/documents$/
	);
	await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute(
		'href',
		/\/en\/documents$/
	);
	// x-default points at the deployment's default locale, so a crawler with
	// no language preference is sent somewhere deterministic.
	await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveAttribute(
		'href',
		/\/de\/documents$/
	);
});

test('portal pages carry Open Graph metadata', async ({ page }) => {
	await page.goto('/de/documents');

	await expect(page.locator('meta[property="og:title"]')).toHaveCount(1);
	await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute('content', 'de');
	await expect(page.locator('meta[name="description"]')).toHaveCount(1);
});

test('the admin area is noindex', async ({ page }) => {
	// Signed in, because an anonymous visitor is redirected to `/auth/sso/login` and
	// would be asserted against the wrong page.
	await page.goto('/auth/sso/login');
	await page.getByPlaceholder('Enter any login').fill('admin');
	await page.getByPlaceholder('and password').fill('any-password');
	await page.getByRole('button', { name: /sign-?in|continue|login/i }).click();

	const consent = page.getByRole('button', { name: /continue|authorize|allow/i });
	if (await consent.isVisible().catch(() => false)) await consent.click();

	const response = await page.goto('/de/admin');

	expect(response?.headers()['x-robots-tag']).toMatch(/noindex/);
	await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
});

test('robots.txt disallows the admin area and names the sitemap', async ({ request }) => {
	const response = await request.get('/robots.txt');
	const body = await response.text();

	expect(body).toMatch(/Disallow: \/admin/);
	expect(body).toMatch(/Disallow: \/api/);
	expect(body).toMatch(/Disallow: \/search/);
	expect(body).toMatch(/Disallow: \/\*\/search/);
	expect(body).toMatch(/Disallow: \/\*\/documents\/pack/);
	expect(body).toMatch(/Sitemap: https?:\/\/\S+\/sitemap\.xml/);
});

test('the sitemap lists every locale of every published section', async ({ request }) => {
	const body = await (await request.get('/sitemap.xml')).text();

	expect(body).toContain('<urlset');
	expect(body).toMatch(/<loc>[^<]*\/de\/documents<\/loc>/);
	expect(body).toMatch(/<loc>[^<]*\/en\/documents<\/loc>/);
	expect(body).toMatch(/hreflang="en"/);
});
