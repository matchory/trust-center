import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { and, eq } from 'drizzle-orm';
import {
	addDocumentFile,
	createCategory,
	createDocument,
	setCategoryTranslation,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import { seedRule } from '../setup/fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessRequest,
	accessRule,
	auditEvent,
	documentCategory,
	document,
	documentFile,
	magicLink,
	requester,
	outboundEmail
} from '../../src/lib/server/db/schema';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import { awaitHydration } from '../helpers/hydration';
import { blankPdf, drawnText } from '../helpers/pdf';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

const SLUG = 'journey-gated-fixture';
const CATEGORY_SLUG = 'journey-fixture';
// Unique per run, so this file's rule cannot decide another spec's submission.
const AUTO_DOMAIN = `journey-auto-${Date.now()}.example`;

let db: Db;
let closeDb: () => Promise<void>;
let documentId: string;
let ruleId: string;
let storedBytes: number;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));

	const categoryId = await createCategory(db, { slug: CATEGORY_SLUG, position: 97 });
	await setCategoryTranslation(db, categoryId, 'de', { name: 'Journey-Fixture' });

	documentId = await createDocument(db, {
		slug: SLUG,
		categoryId,
		tier: 'request',
		position: 0
	});
	await setDocumentTranslation(db, documentId, 'de', {
		title: 'Journey Bericht',
		summary: null
	});
	await updateDocument(db, documentId, { status: 'published' });

	// A real PDF: the watermarker refuses bytes it cannot parse.
	const storage = createLocalStorage(process.env.STORAGE_DIR ?? './data/storage');
	const stored = await storage.put(newStorageKey(), await blankPdf(2));
	storedBytes = stored.size;

	await addDocumentFile(db, {
		documentId,
		locale: 'de',
		storageKey: stored.key,
		sha256: stored.sha256,
		sizeBytes: stored.size,
		filename: 'journey.pdf',
		contentType: 'application/pdf',
		validFrom: null,
		validUntil: null,
		uploadedByStaffId: null
	});

	ruleId = await seedRule(db, { pattern: AUTO_DOMAIN, priority: 4, tiers: ['request'] });
});

test.afterAll(async () => {
	await db.delete(accessRule).where(eq(accessRule.id, ruleId));
	await db.delete(document).where(eq(document.slug, SLUG));
	await db.delete(documentCategory).where(eq(documentCategory.slug, CATEGORY_SLUG));
	await closeDb();
});

test('a prospect requests, verifies, downloads, and is cut off on revocation', async ({
	page,
	context
}) => {
	const email = `journey-${randomUUID()}@${AUTO_DOMAIN}`;

	await page.goto('/de/documents');
	await expect(page.getByTestId(`document-${SLUG}`)).toBeVisible();
	await expect(page.getByTestId(`request-access-${SLUG}`)).toBeVisible();
	await expect(page.getByTestId(`download-${SLUG}`)).toHaveCount(0);

	const publicHtml = await page.content();

	await page.getByTestId(`request-access-${SLUG}`).click();
	await expect(page).toHaveURL(new RegExp(`/de/request\\?document=${documentId}$`));
	await awaitHydration(page);
	await expect(page.getByTestId(`request-document-${SLUG}`)).toBeChecked();
	await expect(page.locator('input[name="documents"]:checked')).toHaveCount(1);
	await expect(page.getByTestId('request-everything')).not.toBeChecked();
	await page.getByTestId('request-email').fill(email);
	await page.fill('input[name="name"]', 'Journey Person');
	await page.fill('input[name="company"]', 'Acme');
	await page.getByTestId('request-submit').click();
	await expect(page.getByTestId('request-submitted')).toBeVisible();

	const [queued] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email));
	expect(queued?.template).toBe('verify_request');
	const linkUrl = String((queued?.payload as { url?: string } | null)?.url ?? '');
	const token = new URL(linkUrl).searchParams.get('token');
	expect(token).toBeTruthy();

	const [request] = await db
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.where(eq(accessRequest.submittedEmail, email));
	expect(request).toBeTruthy();

	await page.goto(`/de/access/verify?token=${encodeURIComponent(token!)}`);
	await expect(page.getByTestId('verify-confirm')).toBeVisible();

	const [beforeConfirm] = await db
		.select({ consumedAt: magicLink.consumedAt })
		.from(magicLink)
		.where(eq(magicLink.requestId, request!.id));
	expect(beforeConfirm?.consumedAt).toBeNull();

	await page.getByTestId('verify-confirm').click();
	await expect(page).toHaveURL(/\/de\/access(\?confirmed=1)?$/);

	const cookies = await context.cookies();
	expect(cookies).toHaveLength(1);
	expect(cookies[0]?.name).toBe('__Secure-tc_requester_session');
	expect(cookies[0]?.path).toBe('/de/access');

	await expect(page.getByTestId(`access-document-${SLUG}`)).toBeVisible();
	const href = await page.getByTestId(`access-download-${SLUG}`).getAttribute('href');
	if (!href) throw new Error('no download link on the gated portal');

	const download = await page.request.get(href);
	expect(download.status()).toBe(200);
	expect(download.headers()['content-type']).toContain('application/pdf');
	expect(download.headers()['cache-control']).toMatch(/no-store/);

	const body = await download.body();
	expect(Number(download.headers()['content-length'])).toBe(body.byteLength);
	expect(body.byteLength).toBeGreaterThan(storedBytes);
	expect(await drawnText(body)).toContain(email);

	const [file] = await db
		.select({ id: documentFile.id })
		.from(documentFile)
		.where(eq(documentFile.documentId, documentId));

	const downloads = await db
		.select({ meta: auditEvent.meta })
		.from(auditEvent)
		.where(
			and(
				eq(auditEvent.action, 'document.downloaded'),
				eq(auditEvent.actorType, 'requester'),
				eq(auditEvent.subjectId, file!.id)
			)
		);
	expect(downloads.length).toBeGreaterThan(0);
	expect(
		downloads.some((row) => (row.meta as { watermarked?: boolean })?.watermarked === true)
	).toBe(true);

	const [person] = await db
		.select({ id: requester.id })
		.from(requester)
		.where(eq(requester.email, email));

	await db
		.update(accessGrant)
		.set({ revokedAt: new Date() })
		.where(eq(accessGrant.requesterId, person!.id));

	const afterRevoke = await page.request.get(href);
	expect(afterRevoke.status()).toBe(404);

	expect(publicHtml).not.toContain(file!.id);
	await page.goto('/de/documents');
	expect(await page.content()).not.toContain(file!.id);
});
