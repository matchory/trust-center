import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { expect, test, type Page } from './fixtures';
import { and, eq, inArray } from 'drizzle-orm';
import { submitRequest } from '../../src/lib/server/access/submit';
import { createGroup, setDocumentGroups } from '../../src/lib/server/access/groups';
import { BY, seedAgreement, seedRule } from '../setup/fixtures';
import {
	addDocumentFile,
	createCategory,
	createDocument,
	setCategoryTranslation,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGroup,
	accessRequest,
	accessRule,
	documentCategory,
	document,
	documentFile,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateTranslation,
	ndaTemplateVersion,
	outboundEmail,
	requester
} from '../../src/lib/server/db/schema';
import { createLocalStorage, newStorageKey } from '../../src/lib/server/storage/local';
import {
	cleanupAccess,
	gateReadyDocument,
	seedAccess,
	signInAs,
	type AccessSeed
} from '../helpers/access';
import { blankPdf, drawnText } from '../helpers/pdf';
import { unzip } from '../helpers/zip';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

// Unique per run, so this file's rule cannot decide another spec's submission.
const AUTO_DOMAIN = `portal-auto-${Date.now()}.example`;
const DENY_DOMAIN = `portal-deny-${Date.now()}.example`;

let db: Db;
let closeDb: () => Promise<void>;
let documentId: string;
let ruleId: string;
let denyRuleId: string;
const seeds: AccessSeed[] = [];
const submittedEmails: string[] = [];

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));

	const categoryId = await createCategory(db, { slug: 'access-portal-fixture', position: 98 });
	await setCategoryTranslation(db, categoryId, 'de', { name: 'Zugriffs-Fixture' });

	documentId = await createDocument(db, {
		slug: 'portal-gated-fixture',
		categoryId,
		tier: 'request',
		position: 0
	});
	await setDocumentTranslation(db, documentId, 'de', {
		title: 'Vertraulicher Bericht',
		summary: null
	});
	await updateDocument(db, documentId, { status: 'published' });

	// A real PDF: the watermarker refuses bytes it cannot parse.
	const storage = createLocalStorage(process.env.STORAGE_DIR ?? './data/storage');
	const stored = await storage.put(newStorageKey(), await blankPdf(2));

	await addDocumentFile(db, {
		documentId,
		locale: 'de',
		storageKey: stored.key,
		sha256: stored.sha256,
		sizeBytes: stored.size,
		filename: 'bericht.pdf',
		contentType: 'application/pdf',
		validFrom: null,
		validUntil: null,
		uploadedByStaffId: null
	});

	ruleId = await seedRule(db, { pattern: AUTO_DOMAIN, priority: 5, tiers: ['request'] });
	denyRuleId = await seedRule(db, { pattern: DENY_DOMAIN, priority: 5, action: 'deny' });
});

test.afterAll(async () => {
	for (const seed of seeds) await cleanupAccess(db, seed);
	if (submittedEmails.length > 0) {
		await db.delete(accessRequest).where(inArray(accessRequest.submittedEmail, submittedEmails));
		await db.delete(requester).where(inArray(requester.email, submittedEmails));
		await db.delete(outboundEmail).where(inArray(outboundEmail.to, submittedEmails));
	}
	await db.delete(accessRule).where(inArray(accessRule.id, [ruleId, denyRuleId]));
	await db.delete(document).where(eq(document.slug, 'portal-gated-fixture'));
	await db.delete(documentCategory).where(eq(documentCategory.slug, 'access-portal-fixture'));
	await closeDb();
});

async function signIn(
	page: Page,
	domain: string,
	locale = 'de',
	options: { track?: boolean } = {}
): Promise<string> {
	const email = `portal-${randomUUID()}@${domain}`;
	if (domain === DENY_DOMAIN || options.track) submittedEmails.push(email);

	const { magicLinkToken } = await submitRequest(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		justification: null,
		documentIds: [documentId],
		tiers: [],
		locale,
		origin: {}
	});

	await page.goto(`/${locale}/access/verify?token=${encodeURIComponent(magicLinkToken)}`);
	await page.getByTestId('verify-confirm').click();

	// A caller's `page.goto` would cancel the pending verification POST and arrive with no session.
	await page.waitForURL(new RegExp(`/${locale}/access(\\?confirmed=1)?$`));

	return email;
}

test('an anonymous visitor is bounced out of the gated subtree', async ({ page }) => {
	await page.goto('/de/access');
	await expect(page).toHaveURL(/\/de\/request\?resume=1$/);
});

test('a verified requester lands on the portal and sees the granted document', async ({
	page,
	context
}) => {
	const email = await signIn(page, AUTO_DOMAIN);

	await expect(page).toHaveURL(/\/de\/access(\?confirmed=1)?$/);
	await expect(page.getByTestId('access-identity')).toContainText(email);
	await expect(page.getByTestId('access-document-portal-gated-fixture')).toBeVisible();
	await expect(page.getByTestId('access-download-portal-gated-fixture')).toBeVisible();

	const cookies = await context.cookies();
	expect(cookies).toHaveLength(1);
	expect(cookies[0]?.name).toBe('__Secure-tc_requester_session');
	expect(cookies[0]?.path).toBe('/de/access');
	expect(cookies[0]?.httpOnly).toBe(true);
});

test('switching locale keeps the requester signed in', async ({ page, context }) => {
	await signIn(page, AUTO_DOMAIN);
	await expect(page).toHaveURL(/\/de\/access(\?confirmed=1)?$/);

	await page.getByTestId('locale-switch-en').click();

	await expect(page).toHaveURL(/\/en\/access$/);
	await expect(page.getByTestId('access-identity')).toBeVisible();
	await expect(page.getByTestId('access-document-portal-gated-fixture')).toBeVisible();

	const cookies = await context.cookies();
	expect(cookies).toHaveLength(1);
	expect(cookies[0]?.name).toBe('__Secure-tc_requester_session');
	expect(cookies[0]?.path).toBe('/en/access');
});

test('the gated portal is never cached', async ({ page }) => {
	await signIn(page, AUTO_DOMAIN);

	const response = await page.goto('/de/access');
	expect(response?.headers()['cache-control']).toContain('no-store');
});

test('a requester whose request is still pending sees no documents', async ({ page }) => {
	await signIn(page, `portal-pending-${Date.now()}.example`, 'de', { track: true });

	await expect(page).toHaveURL(/\/de\/access(\?confirmed=1)?$/);
	await expect(page.getByTestId('access-confirmed')).toHaveText(
		'Ihre E-Mail-Adresse ist bestätigt.'
	);
	await expect(page.getByTestId('access-empty')).toHaveText(
		'Sobald ein Dokument für Sie verfügbar ist, erscheint es hier.'
	);
	await expect(page).toHaveURL(/\/de\/access$/);
	await page.reload();
	await expect(page.getByTestId('access-empty')).toBeVisible();
	await expect(page.getByTestId('access-confirmed')).toHaveCount(0);
	await expect(page.getByTestId('access-document-portal-gated-fixture')).toHaveCount(0);
});

test('signing out revokes the session immediately, at the server', async ({ page, context }) => {
	await signIn(page, AUTO_DOMAIN);

	const stolen = (await context.cookies()).find(
		(cookie) => cookie.name === '__Secure-tc_requester_session'
	);
	if (!stolen) throw new Error('no session cookie to steal — check signIn');

	await page.getByTestId('access-sign-out').click();
	await expect(page).toHaveURL(/\/de\/?$/);
	expect(await context.cookies()).toHaveLength(0);

	await context.addCookies([stolen]);
	await page.goto('/de/access');
	await expect(page).toHaveURL(/\/de\/request\?resume=1$/);
});

test('a spent verification link cannot be replayed', async ({ page }) => {
	const email = `portal-replay-${randomUUID()}@${AUTO_DOMAIN}`;
	const { magicLinkToken } = await submitRequest(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		justification: null,
		documentIds: [documentId],
		tiers: [],
		locale: 'de',
		origin: {}
	});

	const url = `/de/access/verify?token=${encodeURIComponent(magicLinkToken)}`;

	await page.goto(url);
	await page.getByTestId('verify-confirm').click();
	await expect(page).toHaveURL(/\/de\/access(\?confirmed=1)?$/);

	await page.goto(url);
	await page.getByTestId('verify-confirm').click();
	await expect(page.getByTestId('verify-failed')).toBeVisible();
});

test('a grant holder downloads a watermarked copy that names them', async ({ page }) => {
	const email = await signIn(page, AUTO_DOMAIN);

	const href = await page.getByTestId('access-download-portal-gated-fixture').getAttribute('href');
	if (!href) throw new Error('no download link on the gated portal');

	const response = await page.request.get(href);
	expect(response.status()).toBe(200);
	expect(response.headers()['content-disposition']).toMatch(/attachment/);
	expect(response.headers()['cache-control']).toMatch(/no-store/);

	const body = await response.body();

	expect(Number(response.headers()['content-length'])).toBe(body.byteLength);

	const drawn = await drawnText(body);
	expect(drawn).toContain(email);
	expect(drawn).toContain('Acme');
});

test.describe('your documents (P4)', () => {
	test('names nobody when the invitation carried only an address', async ({ page, context }) => {
		const seed = await seedAccess(db, { ready: 1, waiting: 0 });
		seeds.push(seed);
		await db
			.update(requester)
			.set({ name: '', company: '' })
			.where(eq(requester.id, seed.requesterId));
		await signInAs(db, context, seed.requesterId, 'en');
		await page.goto('/en/access');

		await expect(page.getByTestId('access-lead')).toContainText('Your access ends on');
		await expect(page.getByTestId('access-lead')).not.toContainText('Shared with');
		await expect(page.getByTestId('access-closing')).toContainText(
			'Each copy is watermarked with your email address and the time of download.'
		);
	});

	test('says nothing is shared yet while every document waits on an agreement', async ({
		page,
		context
	}) => {
		const seed = await seedAccess(db, { ready: 0, waiting: 1 });
		seeds.push(seed);
		await signInAs(db, context, seed.requesterId, 'en');
		await page.goto('/en/access');

		await expect(page.getByTestId(`access-waiting-${seed.waiting[0]!.slug}`)).toBeVisible();
		await expect(page.getByTestId('access-lead')).toHaveCount(0);
	});

	test('an agreement with no name in any language reads as "Agreement", never its slug', async ({
		page,
		context
	}) => {
		const seed = await seedAccess(db, { ready: 0, waiting: 1 });
		seeds.push(seed);
		await db
			.delete(ndaTemplateTranslation)
			.where(eq(ndaTemplateTranslation.templateId, seed.templateId!));
		await signInAs(db, context, seed.requesterId, 'en');

		await page.goto('/en/access/agreements');
		const card = page.getByTestId(`agreement-${seed.agreementSlug}`);
		await expect(card.getByRole('heading', { level: 2 })).toHaveText('Agreement');
		await expect(page.getByTestId('agreement-back')).toHaveAttribute('href', '/en/access');

		await page.getByTestId(`agreement-open-${seed.agreementSlug}`).click();
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Agreement');
		await expect(page).toHaveTitle(/^Agreement/);
		await expect(page.getByTestId('agreement-typed-name')).toHaveValue('Julie Moreau');
	});

	test('a document that gains an agreement mid-term waits for it, and opens again', async ({
		page,
		context
	}) => {
		const seed = await seedAccess(db, { ready: 2, waiting: 0 });
		seeds.push(seed);
		await signInAs(db, context, seed.requesterId, 'en');
		const [gated, open] = seed.ready;
		await page.goto('/en/access');
		await expect(page.getByTestId(`access-download-${gated!.slug}`)).toBeVisible();

		await gateReadyDocument(db, seed, gated!.id);
		await page.reload();
		await expect(page.getByTestId(`access-waiting-${gated!.slug}`)).toContainText(
			'Agreement pending'
		);
		await expect(page.getByTestId(`access-download-${open!.slug}`)).toBeVisible();
		await expect(page.getByTestId('grant-pending-acceptance')).toContainText(
			'1 document needs your acceptance of an agreement'
		);

		await page.getByTestId(`access-waiting-sign-${gated!.slug}`).click();
		await page.getByTestId(`agreement-open-${seed.agreementSlug}`).click();
		await page.getByTestId('agreement-accept').click();
		await expect(page.getByTestId('agreements-none')).toBeVisible();
		await page.goto('/en/access');
		await expect(page.getByTestId(`access-download-${gated!.slug}`)).toBeVisible();
		await expect(page.getByTestId(`access-waiting-${gated!.slug}`)).toHaveCount(0);
	});

	test('an agreement with no version in force gives nothing to do, and the document says so', async ({
		page,
		context
	}) => {
		const seed = await seedAccess(db, { ready: 0, waiting: 1 });
		seeds.push(seed);
		await db
			.update(ndaTemplateVersion)
			.set({ retiredAt: new Date() })
			.where(eq(ndaTemplateVersion.templateId, seed.templateId!));
		await signInAs(db, context, seed.requesterId, 'en');
		await page.goto('/en/access');

		const row = page.getByTestId(`access-unavailable-${seed.waiting[0]!.slug}`);
		await expect(row).toContainText('Not available right now');
		await expect(row.getByRole('link')).toHaveCount(0);
		await expect(page.getByTestId('access-unavailable-note')).toContainText(
			'You do not need to do anything.'
		);
		await expect(page.getByTestId('grant-pending-acceptance')).toHaveCount(0);
		await expect(page.getByTestId('access-nothing')).toHaveCount(0);

		await page.goto(`/en/access/agreements/${seed.templateId}`);
		await expect(page).toHaveURL(/\/en\/access\/agreements$/);
		await expect(page.getByTestId('agreements-none')).toBeVisible();
	});

	test('does not say there is nothing to do while an agreement can be accepted', async ({
		page,
		context
	}) => {
		const seed = await seedAccess(db, { ready: 0, waiting: 2 });
		seeds.push(seed);
		const slug = `access-retired-${randomUUID().slice(0, 8)}`;
		const { templateId } = await seedAgreement(db, { slug, locales: ['de', 'en'] });
		const groupId = await createGroup(db, { slug, position: 98, ndaTemplateId: templateId }, BY);
		try {
			await setDocumentGroups(db, seed.waiting[1]!.id, [groupId]);
			await db
				.update(ndaTemplateVersion)
				.set({ retiredAt: new Date() })
				.where(eq(ndaTemplateVersion.templateId, templateId));
			await signInAs(db, context, seed.requesterId, 'en');
			await page.goto('/en/access');

			await expect(page.getByTestId('grant-pending-acceptance')).toBeVisible();
			const note = page.getByTestId('access-unavailable-note');
			await expect(note).toContainText('even once you have accepted');
			await expect(note).not.toContainText('You do not need to do anything');
		} finally {
			await setDocumentGroups(db, seed.waiting[1]!.id, []);
			await db.delete(accessGroup).where(eq(accessGroup.id, groupId));
			await db.delete(ndaTemplateVersion).where(eq(ndaTemplateVersion.templateId, templateId));
			await db.delete(ndaTemplate).where(eq(ndaTemplate.id, templateId));
		}
	});

	test('losing the only document to an agreement is not "nothing shared"', async ({
		page,
		context
	}) => {
		const seed = await seedAccess(db, { ready: 1, waiting: 0 });
		seeds.push(seed);
		await gateReadyDocument(db, seed, seed.ready[0]!.id);
		await signInAs(db, context, seed.requesterId, 'en');
		await page.goto('/en/access');

		await expect(page.getByTestId(`access-waiting-sign-${seed.ready[0]!.slug}`)).toHaveAttribute(
			'href',
			'/en/access/agreements'
		);
		await expect(page.getByTestId('access-nothing')).toHaveCount(0);
	});

	test('nobody accepts an agreement that none of their grants asks for', async ({
		page,
		context
	}) => {
		const owner = await seedAccess(db, { ready: 0, waiting: 1 });
		const stranger = await seedAccess(db, { ready: 1, waiting: 0 });
		seeds.push(owner, stranger);
		const path = `/en/access/agreements/${owner.templateId}`;

		await signInAs(db, context, owner.requesterId, 'en');
		await page.goto(path);
		const form = page.locator('form:has([name="versionId"])');
		const versionId = await form.locator('[name="versionId"]').inputValue();
		const sha256 = await form.locator('[name="sha256"]').inputValue();

		await context.clearCookies();
		await signInAs(db, context, stranger.requesterId, 'en');
		await page.goto(path);
		await expect(page).toHaveURL(/\/en\/access\/agreements$/);

		const status = await page.evaluate(
			async ({ path, versionId, sha256 }) => {
				const body = new FormData();
				body.set('typedName', 'Someone Else');
				body.set('versionId', versionId);
				body.set('sha256', sha256);
				return (await fetch(path, { method: 'POST', body })).status;
			},
			{ path, versionId, sha256 }
		);
		expect(status).toBe(403);
		const accepted = await db
			.select({ id: ndaAcceptance.id })
			.from(ndaAcceptance)
			.where(eq(ndaAcceptance.requesterId, stranger.requesterId));
		expect(accepted).toHaveLength(0);
	});

	test('lists ready and waiting documents, says who they are shared with, and offers all at once', async ({
		page,
		context
	}) => {
		const seed = await seedAccess(db, { ready: 2, waiting: 1 });
		seeds.push(seed);
		await signInAs(db, context, seed.requesterId, 'en');
		await page.goto('/en/access');

		const [first, second] = seed.ready;
		const [waiting] = seed.waiting;

		await expect(page.getByTestId('access-identity')).toContainText(seed.email);
		await expect(page.getByTestId('access-sign-out')).toBeVisible();
		await expect(page.getByTestId('header-request-access')).toHaveCount(0);

		await expect(page.getByTestId('access-lead')).toContainText(
			'Shared with Julie Moreau at Acme Industrie SA.'
		);
		await expect(page.getByTestId('access-lead')).toContainText(
			'Your access to some of these documents ends on'
		);

		await expect(page.getByTestId('grant-pending-acceptance')).toContainText(
			'1 document needs your acceptance of an agreement'
		);
		await expect(page.getByTestId('access-open-agreements')).toHaveText('Read and accept');

		await expect(page.getByTestId(`access-document-${first!.slug}`)).toContainText('Available');
		await expect(page.getByTestId(`access-download-${first!.slug}`)).toHaveAccessibleName(
			`Download PDF, ${first!.title}`
		);
		await expect(page.getByTestId(`access-waiting-${waiting!.slug}`)).toContainText(
			'Agreement pending'
		);
		await expect(page.getByTestId(`access-waiting-sign-${waiting!.slug}`)).toHaveAttribute(
			'href',
			'/en/access/agreements'
		);
		await expect(page.getByTestId('access-closing')).toContainText(
			'Each copy is watermarked with your name, company, email address'
		);

		const all = page.getByTestId('access-download-all');
		await expect(all).toBeVisible();
		await expect(page.getByText('2 documents, one ZIP file')).toBeVisible();

		const href = await all.getAttribute('href');
		const response = await page.request.get(href!);
		expect(response.status()).toBe(200);
		expect(response.headers()['content-type']).toBe('application/zip');
		expect(response.headers()['cache-control']).toBe('no-store');
		expect(response.headers()['content-disposition']).toMatch(/^attachment; filename\*=UTF-8''/);

		const entries = await unzip(new Uint8Array(await response.body()));
		expect(Object.keys(entries).sort()).toEqual([`${first!.slug}.pdf`, `${second!.slug}.pdf`]);
		for (const bytes of Object.values(entries)) {
			expect(await drawnText(bytes)).toContain(seed.email);
		}

		await expect(page.getByTestId('access-bundle-busy')).toHaveCount(0);
		await page.goto('/en/access?bundle=busy');
		await expect(page.getByTestId('access-bundle-busy')).toHaveText(
			'The archive could not be prepared. Try again shortly, or download the documents individually below.'
		);
		await page.goto('/en/access?bundle=running');
		await expect(page.getByTestId('access-bundle-running')).toContainText(
			'an earlier archive of yours had not finished'
		);
		await page.goto('/en/access');

		await page.getByTestId('access-open-agreements').click();
		await page.getByTestId(`agreement-open-${seed.agreementSlug}`).click();
		await expect(page.getByTestId('agreement-body')).toBeVisible();
		await expect(page.getByRole('heading', { level: 1 })).toHaveText(
			'Mutual non-disclosure agreement'
		);
		await expect(page.getByTestId('agreement-accept')).toHaveText('Accept the agreement');
	});

	test('offers no "Download all" for a single ready document', async ({ page, context }) => {
		const seed = await seedAccess(db, { ready: 1, waiting: 0 });
		seeds.push(seed);
		await signInAs(db, context, seed.requesterId, 'en');
		await page.goto('/en/access');

		await expect(page.getByTestId(`access-download-${seed.ready[0]!.slug}`)).toBeVisible();
		await expect(page.getByTestId('access-download-all')).toHaveCount(0);
		expect((await page.request.get('/en/access/documents/all')).status()).toBe(404);
	});

	test('offers a file that exists only in another language, and says which', async ({
		page,
		context
	}) => {
		const seed = await seedAccess(db, { ready: 1, waiting: 0 });
		seeds.push(seed);
		const doc = seed.ready[0]!;
		await db
			.delete(documentFile)
			.where(and(eq(documentFile.documentId, doc.id), eq(documentFile.locale, 'de')));
		await signInAs(db, context, seed.requesterId, 'de');
		await page.goto('/de/access');

		await expect(
			page.getByTestId(`access-document-${doc.slug}`).getByTestId('fallback-notice')
		).toHaveText('Nur auf Englisch verfügbar.');
		const href = await page.getByTestId(`access-download-${doc.slug}`).getAttribute('href');
		expect((await page.request.get(href!)).status()).toBe(200);
	});

	test('says before the agreement that a file exists only in another language, and hands out no id', async ({
		page,
		context
	}) => {
		const seed = await seedAccess(db, { ready: 0, waiting: 1 });
		seeds.push(seed);
		const doc = seed.waiting[0]!;
		await db
			.delete(documentFile)
			.where(and(eq(documentFile.documentId, doc.id), eq(documentFile.locale, 'de')));
		const [file] = await db
			.select({ id: documentFile.id })
			.from(documentFile)
			.where(eq(documentFile.documentId, doc.id));
		await signInAs(db, context, seed.requesterId, 'de');
		const response = await page.goto('/de/access');

		await expect(
			page.getByTestId(`access-waiting-${doc.slug}`).getByTestId('fallback-notice')
		).toHaveText('Nur auf Englisch verfügbar.');
		expect(await response!.text()).not.toContain(file!.id);
	});

	test('the archive route refuses a visitor without a session', async ({ request }) => {
		expect((await request.get('/en/access/documents/all')).status()).toBe(404);
	});

	test('a declined requester sees the neutral state, which names no reason', async ({ page }) => {
		await signIn(page, DENY_DOMAIN);

		const nothing = page.getByTestId('access-nothing');
		await expect(nothing).toBeVisible();
		await expect(nothing).toContainText('Derzeit sind keine Dokumente für Sie verfügbar');

		const text = (await page.locator('main').innerText()).toLowerCase();
		for (const word of [
			'declined',
			'denied',
			'rejected',
			'expired',
			'revoked',
			'abgelehnt',
			'abgelaufen',
			'widerrufen'
		]) {
			expect(text).not.toContain(word);
		}
	});

	test('declined, still pending and ended all read the same', async ({ page, context }) => {
		// One page throughout: only it sends this case's own client address.
		const nothingText = async (signInWith: () => Promise<void>) => {
			await context.clearCookies();
			await signInWith();
			await page.goto('/en/access');
			const nothing = page.getByTestId('access-nothing');
			await expect(nothing).toBeVisible();
			return nothing.innerText();
		};

		const declined = await nothingText(async () => {
			await signIn(page, DENY_DOMAIN, 'en');
		});
		expect(declined).toContain('No documents available to you right now');

		const pending = await nothingText(async () => {
			await signIn(page, `portal-pending-${Date.now()}.example`, 'en', { track: true });
		});
		expect(pending).toBe(declined);

		const ended = await nothingText(async () => {
			const seed = await seedAccess(db, { ready: 1, waiting: 0 });
			seeds.push(seed);
			await db
				.update(accessGrant)
				.set({ expiresAt: new Date(Date.now() - 60_000) })
				.where(eq(accessGrant.requesterId, seed.requesterId));
			await signInAs(db, context, seed.requesterId, 'en');
		});
		expect(ended).toBe(declined);
	});

	test('switching language on the documents page keeps the session', async ({ page, context }) => {
		const seed = await seedAccess(db, { ready: 2, waiting: 0 });
		seeds.push(seed);
		await signInAs(db, context, seed.requesterId, 'en');
		await page.goto('/en/access');
		await expect(page.getByTestId('access-download-all')).toBeVisible();

		await page.getByTestId('locale-switch-de').click();
		await expect(page).toHaveURL(/\/de\/access$/);
		await expect(page.getByTestId('access-identity')).toContainText(seed.email);
		await expect(page.getByTestId('access-download-all')).toHaveText('Alle herunterladen');
	});
});

test('a used link shows the one failure page, with the ways on', async ({ page }) => {
	const email = `portal-used-${randomUUID()}@${AUTO_DOMAIN}`;
	submittedEmails.push(email);
	const { magicLinkToken } = await submitRequest(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		justification: null,
		documentIds: [documentId],
		tiers: [],
		locale: 'en',
		origin: {}
	});
	const url = `/en/access/verify?token=${encodeURIComponent(magicLinkToken)}&purpose=verify_request`;

	await page.goto(url);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Confirm your email address');
	await page.getByTestId('verify-confirm').click();
	await expect(page).toHaveURL(/\/en\/access(\?confirmed=1)?$/);

	await page.goto(url);
	await page.getByTestId('verify-confirm').click();
	const failed = page.getByTestId('verify-failed');
	await expect(failed).toBeVisible();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('This link is no longer valid');
	await expect(failed).toContainText('Links can be used once and expire after a while.');
	await expect(page.getByTestId('verify-failed-resume')).toHaveAttribute(
		'href',
		'/en/request#resume'
	);
	await expect(page.getByTestId('verify-failed-new')).toHaveAttribute('href', '/en/request');
});

test.describe('screenshots', { tag: '@shots' }, () => {
	const WIDTHS = [
		{ width: 1440, height: 900 },
		{ width: 390, height: 844 }
	];

	test('the gated pages', async ({ page, context }) => {
		await mkdir('screenshots/portal', { recursive: true });
		const shot = (state: string, scheme: string, width: number) =>
			page.screenshot({
				path: `screenshots/portal/access-${state}-${scheme}-${width}.png`,
				fullPage: true
			});

		const email = `portal-shots-${randomUUID()}@${AUTO_DOMAIN}`;
		submittedEmails.push(email);
		const { magicLinkToken } = await submitRequest(db, {
			email,
			name: 'E2E Person',
			company: 'Acme',
			justification: null,
			documentIds: [documentId],
			tiers: [],
			locale: 'en',
			origin: {}
		});
		for (const size of WIDTHS) {
			await page.setViewportSize(size);
			await page.goto(`/en/access/verify?token=${encodeURIComponent(magicLinkToken)}`);
			await shot('verify', 'light', size.width);
			await page.goto('/en/access/verify?token=none');
			await page.getByTestId('verify-confirm').click();
			await expect(page.getByTestId('verify-failed')).toBeVisible();
			await shot('verify-failed', 'light', size.width);
		}

		const empty = await seedAccess(db, { ready: 0, waiting: 0 });
		seeds.push(empty);
		await signInAs(db, context, empty.requesterId, 'en');
		for (const size of WIDTHS) {
			await page.setViewportSize(size);
			await page.goto('/en/access');
			await expect(page.getByTestId('access-nothing')).toBeVisible();
			await shot('nothing', 'light', size.width);
		}

		await context.clearCookies();
		const seed = await seedAccess(db, { ready: 2, waiting: 1 });
		seeds.push(seed);
		await signInAs(db, context, seed.requesterId, 'en');
		for (const size of WIDTHS) {
			await page.setViewportSize(size);
			await page.goto('/en/access');
			await expect(page.getByTestId('access-download-all')).toBeVisible();
			await shot('documents', 'light', size.width);
			await page.goto(`/en/access/agreements/${seed.templateId}`);
			await expect(page.getByTestId('agreement-body')).toBeVisible();
			await shot('agreement', 'light', size.width);
		}
		await page.setViewportSize(WIDTHS[0]!);
		await page.emulateMedia({ colorScheme: 'dark' });
		await page.goto('/en/access');
		await expect(page.getByTestId('access-download-all')).toBeVisible();
		await shot('documents', 'dark', 1440);
	});
});
