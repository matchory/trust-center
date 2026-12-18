import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	addDocumentFile,
	createCategory,
	createDocument,
	setDocumentTranslation
} from '../../src/lib/server/content/documents';
import { BRANDING_SETTING_KEY, getBranding } from '../../src/lib/server/content/branding';
import { createDb, type Db } from '../../src/lib/server/db';
import { document as documentRow, documentCategory, setting } from '../../src/lib/server/db/schema';
import { newStorageKey } from '../../src/lib/server/storage/local';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { blankPdf } from '../helpers/pdf';
import { applyFixtureTheme, resetTheme, storage } from '../helpers/theme';

/** Serial: these cases replace the logo every portal page reads. */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");

let db: Db;
let closeDb: () => Promise<void>;

/** A storage key anywhere in a body, the shape `newStorageKey` makes. */
const STORAGE_KEY =
	/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	try {
		await resetTheme(db);
	} finally {
		await closeDb();
	}
});

test('an uploaded SVG logo opened directly runs no script in the trust center origin', async ({
	page
}) => {
	const [before] = await db.select().from(setting).where(eq(setting.key, BRANDING_SETTING_KEY));
	let uploadedKey: string | null = null;
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/en/admin/settings/branding');
		await page.getByTestId('branding-logo').setInputFiles({
			name: 'logo.svg',
			mimeType: 'image/svg+xml',
			buffer: Buffer.from(
				'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">' +
					'<script>window.__logoScriptRan = true</script>' +
					'<rect width="10" height="10" fill="#7a2e8c"/></svg>'
			)
		});
		await submitAndWait(page, 'branding-save', '/admin/settings/branding');

		const saved = await getBranding(db);
		expect(saved.logoStorageKey).not.toBeNull();
		expect(saved.logoStorageKey).not.toBe(
			(before?.value as { logoStorageKey?: string } | undefined)?.logoStorageKey
		);
		uploadedKey = saved.logoStorageKey;

		// Opened by the signed-in admin, the victim whose session a script would use.
		const response = await page.goto('/api/branding/logo');
		expect(response?.status()).toBe(200);
		expect(response?.headers()['content-security-policy'] ?? '').toContain('sandbox');
		expect(await page.evaluate(() => document.contentType)).toBe('image/svg+xml');
		expect(
			await page.evaluate(
				() => (window as unknown as { __logoScriptRan?: boolean }).__logoScriptRan ?? false
			)
		).toBe(false);
	} finally {
		if (before) {
			await db
				.update(setting)
				.set({ value: before.value })
				.where(eq(setting.key, BRANDING_SETTING_KEY));
		} else {
			await db.delete(setting).where(eq(setting.key, BRANDING_SETTING_KEY));
		}
		if (uploadedKey) await storage().delete(uploadedKey);
	}
});

test('no storage key reaches a portal page or a console page', async ({ page, request }) => {
	await applyFixtureTheme(db);
	const suffix = randomUUID().slice(0, 8);
	const categoryId = await createCategory(db, { slug: `logo-keys-${suffix}`, position: 98 });
	const documentId = await createDocument(db, {
		slug: `logo-keys-${suffix}`,
		categoryId,
		tier: 'nda',
		position: 0
	});
	await setDocumentTranslation(db, documentId, 'en', { title: 'Keys fixture', summary: null });
	const stored = await storage().put(newStorageKey(), await blankPdf(1));
	await addDocumentFile(db, {
		documentId,
		locale: 'en',
		storageKey: stored.key,
		sha256: stored.sha256,
		sizeBytes: stored.size,
		filename: 'keys.pdf',
		contentType: 'application/pdf',
		validFrom: null,
		validUntil: null,
		uploadedByStaffId: null
	});
	try {
		expect((await request.get('/api/branding/logo')).status()).toBe(200);

		for (const path of ['/en', '/en/__data.json', '/en/request/__data.json']) {
			const response = await request.get(path);
			expect.soft(response.status(), `${path} must render`).toBe(200);
			expect.soft((await response.text()).match(STORAGE_KEY)?.[0] ?? null, path).toBeNull();
		}

		await signInAsAdmin(page);
		const consolePath = `/en/admin/documents/${documentId}/__data.json`;
		const response = await page.request.get(consolePath);
		expect(response.status()).toBe(200);
		const body = await response.text();
		// Its own key: the console's page data also carries the root layout's.
		expect(body).toContain('keys.pdf');
		expect.soft(body.includes(stored.key) ? stored.key : null, consolePath).toBeNull();
	} finally {
		await db.delete(documentRow).where(eq(documentRow.id, documentId));
		await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
		await storage().delete(stored.key);
		await resetTheme(db);
	}
});
