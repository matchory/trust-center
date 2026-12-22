import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { expect, test, type Page } from './fixtures';
import { eq, inArray } from 'drizzle-orm';
import { submitRequest } from '../../src/lib/server/access/requests';
import { seedRule } from '../setup/fixtures';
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
	accessRequest,
	accessRule,
	documentCategory,
	document,
	ndaAcceptance,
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

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

// Auto-approved so verification produces a grant without a human. Unique per
// run so this file's rule cannot decide another spec's submission.
const AUTO_DOMAIN = `portal-auto-${Date.now()}.example`;
// A rule that declines at verification, which mails nobody (task 12's finding).
const DENY_DOMAIN = `portal-deny-${Date.now()}.example`;

let db: Db;
let closeDb: () => Promise<void>;
let documentId: string;
let ruleId: string;
let denyRuleId: string;
// What the P4 cases seed, removed in afterAll whatever happened.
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

	// A real PDF, not a plausible-looking string: the watermarker refuses bytes
	// it cannot parse, so a fake fixture would fail the download rather than
	// exercise it.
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
		// A verified request goes with its requester, an unverified one by its
		// address; the confirmation mail by address.
		await db.delete(accessRequest).where(inArray(accessRequest.submittedEmail, submittedEmails));
		await db.delete(requester).where(inArray(requester.email, submittedEmails));
		await db.delete(outboundEmail).where(inArray(outboundEmail.to, submittedEmails));
	}
	await db.delete(accessRule).where(inArray(accessRule.id, [ruleId, denyRuleId]));
	await db.delete(document).where(eq(document.slug, 'portal-gated-fixture'));
	await db.delete(documentCategory).where(eq(documentCategory.slug, 'access-portal-fixture'));
	await closeDb();
});

/**
 * Submits through the server module rather than the form. The form has its own
 * coverage in request.spec.ts, and what every case here is about starts after
 * verification.
 */
async function signIn(
	page: Page,
	domain: string,
	locale = 'de',
	options: { track?: boolean } = {}
): Promise<string> {
	const email = `portal-${randomUUID()}@${domain}`;
	// On the cleanup list before anything is written, so a sign-in that fails
	// part-way still leaves nothing behind.
	if (domain === DENY_DOMAIN || options.track) submittedEmails.push(email);

	const { magicLinkToken } = await submitRequest(db, {
		email,
		name: 'E2E Person',
		company: 'Acme',
		justification: null,
		documentIds: [documentId],
		tiers: [],
		locale,
		linkTtlMinutes: 60
	});

	await page.goto(`/${locale}/access/verify?token=${encodeURIComponent(magicLinkToken)}`);
	await page.getByTestId('verify-confirm').click();

	// The click's navigation has to land before this returns. Most callers
	// follow with a retrying assertion and tolerate an in-flight one, but a
	// caller that follows with `page.goto` does not: the goto cancels the
	// pending verification POST and requests the gated subtree with no session
	// cookie yet, which bounces to the *public* request form — and asserting on
	// that response's headers fails on cache-control rather than on the sign-in
	// that actually did not happen.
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

	// Exactly one cookie, and only for the gated subtree.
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

	// The session cookie is scoped to a locale's own subtree, so switching
	// language is the one navigation that can silently end a session. It must
	// carry the requester across rather than dropping them on the request form.
	await expect(page).toHaveURL(/\/en\/access$/);
	await expect(page.getByTestId('access-identity')).toBeVisible();
	await expect(page.getByTestId('access-document-portal-gated-fixture')).toBeVisible();

	// Still exactly one cookie, now scoped to the locale actually being read.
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
	// No rule matches this domain, so the decision is `review` — spec §9.3's
	// "everything else becomes pending". The session exists; the grant does not.
	await signIn(page, `portal-pending-${Date.now()}.example`, 'de', { track: true });

	await expect(page).toHaveURL(/\/de\/access(\?confirmed=1)?$/);
	// The confirmation worked, said in words that hold whatever the request's
	// outcome; and the empty state promises no approval.
	await expect(page.getByTestId('access-confirmed')).toHaveText(
		'Ihre E-Mail-Adresse ist bestätigt.'
	);
	await expect(page.getByTestId('access-empty')).toHaveText(
		'Sobald ein Dokument für Sie verfügbar ist, erscheint es hier.'
	);
	// Said once: the marker leaves the address, so a reload does not repeat it.
	await expect(page).toHaveURL(/\/de\/access$/);
	await page.reload();
	await expect(page.getByTestId('access-empty')).toBeVisible();
	await expect(page.getByTestId('access-confirmed')).toHaveCount(0);
	await expect(page.getByTestId('access-document-portal-gated-fixture')).toHaveCount(0);
});

test('signing out revokes the session immediately, at the server', async ({ page, context }) => {
	await signIn(page, AUTO_DOMAIN);

	// Taken before signing out, so the check below is that the *server* stopped
	// honouring it — not merely that the browser forgot it.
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
		linkTtlMinutes: 60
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
	// Every download is audited, so no cache may satisfy one on our behalf.
	expect(response.headers()['cache-control']).toMatch(/no-store/);

	const body = await response.body();

	// The stored size would truncate the response at the byte the unstamped
	// file ended, and a browser would report a corrupt download.
	expect(Number(response.headers()['content-length'])).toBe(body.byteLength);

	const drawn = await drawnText(body);
	expect(drawn).toContain(email);
	expect(drawn).toContain('Acme');
});

test.describe('your documents (P4)', () => {
	test('names nobody when the invitation carried only an address', async ({ page, context }) => {
		// An operator may invite an address and nothing else. The page then read
		// "Shared with  at ." and promised a name and company on every copy.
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

		// The waiting row arrives first, so the lead's absence is read on a drawn page.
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

		// The form's hidden fields as the person it is meant for sees them.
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

		// The header says who is signed in, in place of the request button.
		await expect(page.getByTestId('access-identity')).toContainText(seed.email);
		await expect(page.getByTestId('access-sign-out')).toBeVisible();
		await expect(page.getByTestId('header-request-access')).toHaveCount(0);

		await expect(page.getByTestId('access-lead')).toContainText(
			'Shared with Julie Moreau at Acme Industrie SA.'
		);
		// The waiting document's access has not started, so it does not end with
		// the two ready ones: the date is when some of them end.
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

		const entries = unzipSync(new Uint8Array(await response.body()));
		expect(Object.keys(entries).sort()).toEqual([`${first!.slug}.pdf`, `${second!.slug}.pdf`]);
		for (const bytes of Object.values(entries)) {
			expect(await drawnText(bytes)).toContain(seed.email);
		}

		// Where the archive route sends a person while it is already building as
		// many as it may. The address can be opened from a bookmark, so the
		// sentence does not claim that anything is being built.
		await expect(page.getByTestId('access-bundle-busy')).toHaveCount(0);
		await page.goto('/en/access?bundle=busy');
		await expect(page.getByTestId('access-bundle-busy')).toHaveText(
			'The archive could not be prepared. Try again shortly, or download the documents individually below.'
		);
		await page.goto('/en/access');

		// "Read and accept" leads to the agreement, named in the reader's language.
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

		// The page has rendered its one download before its absence is asserted.
		await expect(page.getByTestId(`access-download-${seed.ready[0]!.slug}`)).toBeVisible();
		await expect(page.getByTestId('access-download-all')).toHaveCount(0);
		// And the route agrees: one file is the single download.
		expect((await page.request.get('/en/access/documents/all')).status()).toBe(404);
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

	// One state for every reason there is nothing to show, and the same words
	// for each: captured once from the declined case and compared exactly, so
	// the three cannot drift apart.
	test('declined, still pending and ended all read the same', async ({ page, context }) => {
		// One page throughout, so every request carries this case's own client
		// address; the cookie is cleared between outcomes.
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
			// No rule matches, so the request waits for a person.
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
		linkTtlMinutes: 60
	});
	// As the confirmation mail writes it: the purpose names the page's action.
	const url = `/en/access/verify?token=${encodeURIComponent(magicLinkToken)}&purpose=confirm`;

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

// Not a test: a look at the gated pages, run on demand with SHOTS=1 and
// compared with P4 and the request page by eye; `screenshots/` is git-ignored.
test.describe('screenshots', () => {
	test.skip(!process.env.SHOTS, 'set SHOTS=1 to capture');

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

		// A verify link of its own for the confirm and failure states.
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
			linkTtlMinutes: 60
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
