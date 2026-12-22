import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { BRANDING_SETTING_KEY } from '../../src/lib/server/content/branding';
import { createDb, type Db } from '../../src/lib/server/db';
import { document, documentCategory, setting } from '../../src/lib/server/db/schema';
import { withBranding } from '../helpers/theme';
import { seedDocument } from '../setup/fixtures';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

// Serial: publishes documents, changes branding and asserts absence. The discovery files name no
// document and no console path beyond /admin; security.txt needs a contact saved within a year.

const DAY = 24 * 60 * 60 * 1000;

let db: Db;
let closeDb: (() => Promise<void>) | undefined;
const suffix = randomUUID().slice(0, 8);
const slugs = {
	public: `discovery-public-${suffix}`,
	request: `discovery-request-${suffix}`,
	nda: `discovery-nda-${suffix}`,
	draft: `discovery-draft-${suffix}`
};
const documentIds: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	documentIds.push(await seedDocument(db, { slug: slugs.public, tier: 'public' }));
	documentIds.push(await seedDocument(db, { slug: slugs.request, tier: 'request' }));
	documentIds.push(await seedDocument(db, { slug: slugs.nda, tier: 'nda' }));
	documentIds.push(await seedDocument(db, { slug: slugs.draft, tier: 'public', status: 'draft' }));
});

test.afterAll(async () => {
	try {
		if (documentIds.length > 0) {
			await db.delete(document).where(inArray(document.id, documentIds));
			await db.delete(documentCategory).where(
				inArray(
					documentCategory.slug,
					Object.values(slugs).map((slug) => `cat-${slug}`)
				)
			);
		}
	} finally {
		await closeDb?.();
	}
});

test('robots.txt and the sitemap name sections only, and no console path beyond /admin', async ({
	request,
	baseURL
}) => {
	const robots = await request.get('/robots.txt');
	expect(robots.status()).toBe(200);
	const disallowed = (await robots.text())
		.split('\n')
		.filter((line) => line.startsWith('Disallow:'))
		.map((line) => line.slice('Disallow:'.length).trim());
	expect(disallowed).toContain('/admin');
	// The staff area is named once, at its root, and nothing beneath it is.
	expect(disallowed.filter((path) => path.startsWith('/admin'))).toEqual(['/admin']);

	const sitemap = await request.get('/sitemap.xml');
	expect(sitemap.status()).toBe(200);
	const body = await sitemap.text();
	const locs = [...body.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]!);
	const hrefs = [...body.matchAll(/href="([^"]*)"/g)].map((match) => match[1]!);
	// Always listed, so an empty sitemap fails rather than passes; the request
	// form too, because this file publishes a gated document.
	expect(locs).toContain(`${baseURL}/en`);
	expect(locs).toContain(`${baseURL}/en/request`);

	const section = new RegExp(
		`^${baseURL}/(de|en)(/(documents|controls|subprocessors|faq|updates|subscribe|request))?$`
	);
	// The gated and unpublished first: a listed document is a leak by name.
	for (const slug of [slugs.request, slugs.nda, slugs.draft, slugs.public]) {
		expect(body).not.toContain(slug);
	}
	for (const url of [...locs, ...hrefs]) expect(url).toMatch(section);
});

test('security.txt is served only while its contact was saved less than a year ago', async ({
	request
}) => {
	await withBranding(db, { securityContactEmail: 'security@discovery.example' }, async () => {
		const fresh = await request.get('/.well-known/security.txt', { maxRedirects: 0 });
		expect(fresh.status()).toBe(200);
		const expires = /^Expires: (\S+)$/m.exec(await fresh.text())?.[1];
		expect(expires).toBeDefined();
		const left = new Date(expires!).getTime() - Date.now();
		expect(left).toBeGreaterThan(0);
		expect(left).toBeLessThanOrEqual(366 * DAY);

		// The same contact saved thirteen months ago: an expired file is not served.
		const [row] = await db.select().from(setting).where(eq(setting.key, BRANDING_SETTING_KEY));
		const savedAt = new Date(Date.now() - 396 * DAY).toISOString();
		await db
			.update(setting)
			.set({ value: { ...(row!.value as Record<string, unknown>), savedAt } })
			.where(eq(setting.key, BRANDING_SETTING_KEY));

		const stale = await request.get('/.well-known/security.txt', { maxRedirects: 0 });
		expect(stale.status()).toBe(404);
	});
});
