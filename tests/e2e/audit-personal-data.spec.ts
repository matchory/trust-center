import { randomUUID } from 'node:crypto';
import { eq, gt, inArray, max } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	addDocumentFile,
	createCategory,
	createDocument,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	accessRule,
	auditEvent,
	document,
	documentCategory,
	outboundEmail,
	requester
} from '../../src/lib/server/db/schema';
import { newStorageKey } from '../../src/lib/server/storage/local';
import { lastMailUrl } from '../helpers/db';
import { awaitHydration } from '../helpers/hydration';
import { blankPdf } from '../helpers/pdf';
import { storage } from '../helpers/theme';
import { seedRule } from '../setup/fixtures';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

// Requester personal data may reach `audit_event` only in the erasable `ip`, `ua` and
// `actor_id`; a marker typed into every field is searched for in `meta` and `subject_id`.

const MARK = `qx${randomUUID().replaceAll('-', '').slice(0, 10)}`;
const DOMAIN = `audit-pd-${randomUUID().slice(0, 8)}.example`;
const EMAIL = `${MARK}@${DOMAIN}`;
const SLUG = `audit-pd-${randomUUID().slice(0, 8)}`;

let db: Db;
let closeDb: () => Promise<void>;
let ruleId: string;
let categoryId: string;
let storageKey: string;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	categoryId = await createCategory(db, { slug: SLUG, position: 96 });
	const documentId = await createDocument(db, { slug: SLUG, categoryId, tier: 'request' });
	await setDocumentTranslation(db, documentId, 'en', { title: 'Audit report', summary: null });
	await updateDocument(db, documentId, { status: 'published' });
	const stored = await storage().put(newStorageKey(), await blankPdf(1));
	storageKey = stored.key;
	await addDocumentFile(db, {
		documentId,
		locale: 'en',
		storageKey: stored.key,
		sha256: stored.sha256,
		sizeBytes: stored.size,
		filename: `${SLUG}.pdf`,
		contentType: 'application/pdf',
		validFrom: null,
		validUntil: null,
		uploadedByStaffId: null
	});
	// Auto-approved, so verification produces a grant without a person.
	ruleId = await seedRule(db, { pattern: DOMAIN, priority: 5, tiers: ['request'] });
});

test.afterAll(async () => {
	await db.delete(accessRequest).where(eq(accessRequest.submittedEmail, EMAIL));
	await db.delete(requester).where(eq(requester.email, EMAIL));
	await db.delete(outboundEmail).where(eq(outboundEmail.to, EMAIL));
	await db.delete(accessRule).where(eq(accessRule.id, ruleId));
	await db.delete(document).where(eq(document.slug, SLUG));
	await db.delete(documentCategory).where(inArray(documentCategory.id, [categoryId]));
	await storage().delete(storageKey);
	await closeDb();
});

test("a requester's name, company, address and justification stay out of audit meta and subject ids", async ({
	page
}) => {
	const [before] = await db.select({ seq: max(auditEvent.seq) }).from(auditEvent);
	const since = before?.seq ?? 0n;

	// Submit.
	await page.goto('/en/request');
	await awaitHydration(page);
	await page.getByTestId('request-email').fill(EMAIL);
	await page.fill('input[name="name"]', `Name ${MARK}`);
	await page.fill('input[name="company"]', `Company ${MARK}`);
	await page.fill('textarea[name="justification"]', `Reason ${MARK}`);
	// Its own document, not everything: another spec's agreement-gated document would send a
	// blanket to review instead of the rule.
	await page.getByTestId(`request-document-${SLUG}`).check();
	await page.getByTestId('request-submit').click();
	await expect(page.getByTestId('request-submitted')).toBeVisible();

	// Verify, which the rule approves.
	await page.goto(await lastMailUrl(db, EMAIL, 'verify_request'));
	await page.getByTestId('verify-confirm').click();
	await page.waitForURL(/\/en\/access(\?confirmed=1)?$/);

	// Download what was granted.
	const href = await page.getByTestId(`access-download-${SLUG}`).getAttribute('href');
	expect(href).toBeTruthy();
	expect((await page.request.get(href!)).status()).toBe(200);

	// The rows the journey wrote, and the person they are about.
	const [person] = await db.select().from(requester).where(eq(requester.email, EMAIL));
	expect(person?.name).toBe(`Name ${MARK}`);
	const rows = await db.select().from(auditEvent).where(gt(auditEvent.seq, since));
	// The submission is the system's (the address is unproven); the rest are the person's.
	const actions = rows
		.filter((row) => row.actorId === person!.id || row.action === 'access_request.submitted')
		.map((row) => row.action);
	expect(actions).toContain('access_request.submitted');
	expect(actions).toContain('access_request.approved');
	expect(actions).toContain('document.downloaded');

	// Every row since the journey began, not only the ones attributed to it.
	const mark = MARK.toLowerCase();
	for (const row of rows) {
		const where = `${row.action} #${row.seq}`;
		expect(JSON.stringify(row.meta ?? null).toLowerCase(), where).not.toContain(mark);
		expect((row.subjectId ?? '').toLowerCase(), where).not.toContain(mark);
	}
});
