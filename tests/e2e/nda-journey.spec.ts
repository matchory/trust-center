import { expect, test } from './fixtures';
import { eq } from 'drizzle-orm';
import { addDocumentFile } from '../../src/lib/server/content/documents';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessRequest,
	accessRequestDocument,
	documentFile,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateVersion,
	outboundEmail,
	requester
} from '../../src/lib/server/db/schema';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import { gotoAdmin, seedRequestForAgreement, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { docxWith } from '../helpers/docx';
import { awaitHydration } from '../helpers/hydration';
import { blankPdf, drawnText } from '../helpers/pdf';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(() => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await closeDb();
});

async function attachFile(documentId: string): Promise<number> {
	const storage = createLocalStorage(process.env.STORAGE_DIR ?? './data/storage');
	const stored = await storage.put(newStorageKey(), await blankPdf(2));

	for (const locale of ['de', 'en']) {
		await addDocumentFile(db, {
			documentId,
			locale,
			storageKey: stored.key,
			sha256: stored.sha256,
			sizeBytes: stored.size,
			contentType: 'application/pdf',
			filename: 'gated.pdf',
			validFrom: null,
			validUntil: null,
			uploadedByStaffId: null
		});
	}

	return stored.size;
}

test('an NDA-gated document is requested, approved, accepted and downloaded', async ({ page }) => {
	await signInAsAdmin(page);
	const { requestId, documentId, documentSlug, agreementSlug, email } =
		await seedRequestForAgreement(page, db);
	const storedBytes = await attachFile(documentId);

	await gotoAdmin(page, `/de/admin/requests/${requestId}`);
	await expect(page.getByTestId('requirement-row')).toHaveCount(1);
	await expect(page.getByTestId('requirement-waive')).not.toBeChecked();
	await page.getByTestId('decision-verdict-approve').check();
	await submitAndWait(page, 'decision-approve', '?/decide');

	const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId));
	expect(grant?.expiresAt).toBeNull();
	expect(grant?.acceptanceDueAt).not.toBeNull();

	const approvalMail = (
		await db.select().from(outboundEmail).where(eq(outboundEmail.to, email))
	).map((row) => row.template);
	expect(approvalMail).toContain('request_acceptance_required');
	expect(approvalMail).not.toContain('request_approved');

	await page.goto('/de/access');
	await awaitHydration(page);
	await expect(page.getByTestId('grant-pending-acceptance')).toBeVisible();
	await expect(page.getByTestId('grant-pending-acceptance')).toContainText(
		'Für 1 Dokument ist Ihre Zustimmung zu einer Vereinbarung nötig'
	);
	await expect(page.getByTestId(`access-waiting-${documentSlug}`)).toContainText(
		'Vereinbarung ausstehend'
	);
	await expect(page.getByTestId(`access-document-${documentSlug}`)).toHaveCount(0);
	await expect(page.getByTestId('access-download-all')).toHaveCount(0);

	const [file] = await db
		.select({ id: documentFile.id })
		.from(documentFile)
		.where(eq(documentFile.documentId, documentId));
	const downloadUrl = `/de/access/documents/${file!.id}`;
	expect((await page.request.get(downloadUrl)).status()).toBe(404);

	await page.getByTestId('access-open-agreements').click();
	await awaitHydration(page);
	await page.getByTestId(`agreement-open-${agreementSlug}`).click();
	await awaitHydration(page);

	await expect(page.getByTestId('agreement-body')).toBeVisible();
	await expect(page.getByTestId('agreement-accept')).toHaveText('Verbindlich zustimmen');
	const agreementName = `Vereinbarung ${agreementSlug.slice('vereinbarung-'.length)}`;
	await expect(page.getByRole('heading', { level: 1 })).toHaveText(agreementName);
	await expect(page.getByTestId('agreement-back')).toHaveAttribute('href', '/de/access');
	await expect(page.getByTestId('agreement-typed-name')).toHaveValue('E2E Person');
	await page.getByTestId('agreement-typed-name').fill('Šimon Čech');
	await submitAndWait(page, 'agreement-accept', `/access/agreements/`);
	await expect(page.getByTestId('agreements-none')).toBeVisible();

	const [person] = await db.select().from(requester).where(eq(requester.email, email));
	const accepted = async () => {
		const [row] = await db
			.select()
			.from(ndaAcceptance)
			.where(eq(ndaAcceptance.requesterId, person!.id));
		return row;
	};
	await expect
		.poll(async () => (await accepted())?.recordPdfKey, { timeout: 20_000 })
		.toMatch(/\S/);
	const acceptance = await accepted();
	expect(acceptance?.typedName).toBe('Šimon Čech');
	expect(acceptance?.templateSha256).toMatch(/^[0-9a-f]{64}$/);

	const recordMail = (
		await db.select().from(outboundEmail).where(eq(outboundEmail.to, email))
	).filter((row) => row.template === 'nda_record');
	expect(recordMail).toHaveLength(1);
	expect(
		(recordMail[0]!.payload as { attachments?: { filename: string; storageKey: string }[] })
			.attachments?.[0]
	).toMatchObject({ filename: `${agreementName} v1 (Zustimmungsnachweis).pdf` });

	const [activated] = await db.select().from(accessGrant).where(eq(accessGrant.id, grant!.id));
	expect(activated?.expiresAt).not.toBeNull();
	expect(activated?.acceptanceDueAt).toBeNull();

	await page.goto('/de/access');
	await awaitHydration(page);
	await expect(page.getByTestId(`access-document-${documentSlug}`)).toBeVisible();
	await expect(page.getByTestId('grant-pending-acceptance')).toHaveCount(0);
	await expect(page.getByTestId(`access-waiting-${documentSlug}`)).toHaveCount(0);

	const download = await page.request.get(downloadUrl);
	expect(download.status()).toBe(200);

	const body = await download.body();
	expect(body.byteLength).toBeGreaterThan(storedBytes);
	expect(await drawnText(body)).toContain(email);

	const recordHref = await page
		.getByTestId(`access-record-download-${agreementSlug}`)
		.getAttribute('href');
	if (!recordHref) throw new Error('no record link on the portal');

	const record = await page.request.get(recordHref);
	expect(record.status()).toBe(200);
	expect(record.headers()['content-type']).toContain('application/pdf');
	// RFC 8187: parentheses are not attr-chars, so they are escaped too.
	const recordName = `${agreementName} v1 (Zustimmungsnachweis).pdf`;
	expect(record.headers()['content-disposition']).toBe(
		`attachment; filename="${recordName}"; filename*=UTF-8''${encodeURIComponent(recordName)
			.replaceAll('(', '%28')
			.replaceAll(')', '%29')}`
	);
	expect(await drawnText(await record.body())).toContain('Šimon Čech');
});

test('a second request by a requester holding a current acceptance activates at once', async ({
	page
}) => {
	await signInAsAdmin(page);
	const first = await seedRequestForAgreement(page, db);
	await attachFile(first.documentId);

	await gotoAdmin(page, `/de/admin/requests/${first.requestId}`);
	await page.getByTestId('decision-verdict-approve').check();
	await submitAndWait(page, 'decision-approve', '?/decide');

	await page.goto('/de/access');
	await awaitHydration(page);
	await page.getByTestId('access-open-agreements').click();
	await awaitHydration(page);
	await page.getByTestId(`agreement-open-${first.agreementSlug}`).click();
	await awaitHydration(page);
	await page.getByTestId('agreement-typed-name').fill('Šimon Čech');
	await submitAndWait(page, 'agreement-accept', `/access/agreements/`);

	const [person] = await db.select().from(requester).where(eq(requester.email, first.email));
	const second = await seedSecondRequest(first.documentId, person!.id);

	await gotoAdmin(page, `/de/admin/requests/${second}`);
	await page.getByTestId('decision-verdict-approve').check();
	await submitAndWait(page, 'decision-approve', '?/decide');

	const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.requestId, second));
	expect(grant?.expiresAt).not.toBeNull();
	expect(grant?.acceptanceDueAt).toBeNull();
});

async function seedSecondRequest(documentId: string, requesterId: string): Promise<string> {
	const [row] = await db
		.insert(accessRequest)
		.values({ requesterId, status: 'pending' })
		.returning({ id: accessRequest.id });

	await db.insert(accessRequestDocument).values({ requestId: row!.id, documentId });
	return row!.id;
}

test('refuses an import into a version somebody has already accepted', async ({ page }) => {
	await signInAsAdmin(page);
	const seeded = await seedRequestForAgreement(page, db);

	await gotoAdmin(page, `/de/admin/requests/${seeded.requestId}`);
	await page.getByTestId('decision-verdict-approve').check();
	await submitAndWait(page, 'decision-approve', '?/decide');

	await page.goto('/de/access');
	await awaitHydration(page);
	await page.getByTestId('access-open-agreements').click();
	await awaitHydration(page);
	await page.getByTestId(`agreement-open-${seeded.agreementSlug}`).click();
	await awaitHydration(page);
	await page.getByTestId('agreement-typed-name').fill('Šimon Čech');
	await submitAndWait(page, 'agreement-accept', `/access/agreements/`);

	const [template] = await db
		.select()
		.from(ndaTemplate)
		.where(eq(ndaTemplate.slug, seeded.agreementSlug));
	const [version] = await db
		.select()
		.from(ndaTemplateVersion)
		.where(eq(ndaTemplateVersion.templateId, template!.id));

	const response = await page.request.post(
		`/de/admin/agreements/${template!.id}/versions/${version!.id}?/import`,
		{
			headers: { origin: new URL(page.url()).origin },
			multipart: {
				locale: 'de',
				file: {
					name: 'nda.docx',
					mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
					buffer: Buffer.from(docxWith([{ text: 'Neuer Text.' }]))
				}
			}
		}
	);

	// SvelteKit answers a scripted POST with HTTP 200 and the failure inside.
	const result = (await response.json()) as { type: string; status: number; data: string };
	expect(result.type).toBe('failure');
	expect(result.status).toBe(409);
	expect(result.data).toContain('published');
});
