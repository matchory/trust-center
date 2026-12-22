import type { Locator } from '@playwright/test';
import { desc, eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { outboundEmail } from '../../src/lib/server/db/schema';
import {
	createRequesterSession,
	REQUESTER_SESSION_COOKIE,
	upsertRequester
} from '../../src/lib/server/identity/requester';
import { expect, test } from './fixtures';
import { publishRequestableDocument } from '../helpers/access';

// Spec §9.9's return visit. The consuming half of this flow has existed since
// Phase 2 — /access/verify accepts a `sign_in` token — so what is under test
// here is the issuing half and, just as much, that a lapsed requester is TOLD
// what happened instead of being dropped on a fresh request form.
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;

let unpublish: (() => Promise<void>) | undefined;

// The request form is offered only while a gated document is published.
test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	unpublish = await publishRequestableDocument(db);
});

test.afterAll(async () => {
	try {
		await unpublish?.();
	} finally {
		await closeDb();
	}
});

test('a requester with no session is sent to the request page and told why', async ({ page }) => {
	await page.goto('/de/access');

	await expect(page).toHaveURL(/\/de\/request\?resume=1$/);
	// Worded for anybody without a session, the stranger who never had one
	// included: no "your session has expired".
	await expect(page.getByRole('heading', { level: 1 })).toHaveText(
		'Melden Sie sich an, um Ihre Dokumente zu sehen'
	);
	await expect(page.getByTestId('resume-notice')).toContainText(
		'Eine neue Anfrage ist nicht nötig.'
	);
	await expect(page.locator('main')).not.toContainText('abgelaufen');
	// The steps are a request's, so they stand beside that form and not beside
	// the sign-in form above it.
	const top = async (locator: Locator) => (await locator.boundingBox())!.y;
	expect(await top(page.getByTestId('request-steps'))).toBeGreaterThan(
		await top(page.getByTestId('resume-send'))
	);
});

test('the request page carries no such notice when it was not a redirect', async ({ page }) => {
	// The notice explains a redirect. Shown unconditionally it would tell a
	// first-time visitor their session had expired, which they never had.
	await page.goto('/de/request');

	// The page has arrived, so the absence below is the page's and not a race.
	await expect(page.getByTestId('request-submit')).toBeVisible();
	await expect(page.getByTestId('resume-notice')).toHaveCount(0);
});

test('a known and an unknown address produce the same response', async ({ page }) => {
	// Spec §9.1's enumeration resistance, on the second surface that now takes
	// an address from an anonymous caller.
	const known = await upsertRequester(db, {
		email: `e2e-resume-known-${Date.now()}@acme.example`,
		name: 'E2E Person',
		company: 'Acme',
		locale: 'de'
	});

	const unknown = `e2e-resume-nobody-${Date.now()}@acme.example`;

	await page.goto('/de/request?resume=1');
	await page.getByTestId('resume-email').fill(known.email);
	await page.getByTestId('resume-send').click();
	const first = await page.getByTestId('resume-submitted').innerHTML();

	await page.goto('/de/request?resume=1');
	await page.getByTestId('resume-email').fill(unknown);
	await page.getByTestId('resume-send').click();
	const second = await page.getByTestId('resume-submitted').innerHTML();

	// The confirmation repeats the typed address, which is the visitor's own
	// input and differs by construction; everything else must not.
	expect(first).toContain(known.email);
	expect(second.replaceAll(unknown, '{address}')).toBe(first.replaceAll(known.email, '{address}'));
});

test('the resume form sets no cookie', async ({ page, context }) => {
	// The portal's permanent guarantee: only the gated /access subtree may set
	// one, and this form is public.
	await page.goto('/de/request?resume=1');
	await page.getByTestId('resume-email').fill(`e2e-resume-cookie-${Date.now()}@acme.example`);
	await page.getByTestId('resume-send').click();

	expect(await context.cookies()).toHaveLength(0);
});

test('a returning requester signs back in with the link they are sent', async ({ page }) => {
	const person = await upsertRequester(db, {
		email: `e2e-resume-journey-${Date.now()}@acme.example`,
		name: 'E2E Person',
		company: 'Acme',
		locale: 'de'
	});

	await page.goto('/de/request?resume=1');
	await page.getByTestId('resume-email').fill(person.email);
	await page.getByTestId('resume-send').click();
	await expect(page.getByTestId('resume-submitted')).toBeVisible();

	const [queued] = await db
		.select({ payload: outboundEmail.payload, template: outboundEmail.template })
		.from(outboundEmail)
		.where(eq(outboundEmail.to, person.email))
		.orderBy(desc(outboundEmail.createdAt))
		.limit(1);

	expect(queued?.template).toBe('sign_in');

	const linkUrl = String((queued?.payload as { url?: string } | null)?.url ?? '');
	const token = new URL(linkUrl).searchParams.get('token');
	expect(token).toBeTruthy();

	await page.goto(`/de/access/verify?token=${encodeURIComponent(token!)}`);
	// A sign-in link, so the page signs in rather than "confirms an address".
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Bei Ihren Dokumenten anmelden');
	await expect(page.getByTestId('verify-confirm')).toHaveText('Anmelden');
	await page.click('button[type="submit"]');

	// The whole point: back inside the gated subtree without filing anything new.
	await expect(page).toHaveURL(/\/de\/access$/);
	await expect(page.getByTestId('access-identity')).toBeVisible();
	await expect(page.getByTestId('access-confirmed')).toHaveCount(0);
});

test('an unknown address still spends the budget, so the form cannot be used to probe', async ({
	page
}) => {
	// The limiter is charged BEFORE the lookup, deliberately: if it were charged
	// only when an address turned out to be known, an attacker could try
	// addresses without limit and read the difference. Five per hour per client
	// address, matching the request form.
	//
	// Every case gets its own client address (./fixtures), so this budget is
	// this test's alone.
	for (let i = 0; i < 5; i++) {
		await page.goto('/de/request?resume=1');
		await page.getByTestId('resume-email').fill(`e2e-resume-probe-${i}-${Date.now()}@acme.example`);
		await page.getByTestId('resume-send').click();
		await expect(page.getByTestId('resume-submitted')).toBeVisible();
	}

	await page.goto('/de/request?resume=1');
	await page.getByTestId('resume-email').fill(`e2e-resume-probe-6-${Date.now()}@acme.example`);
	await page.getByTestId('resume-send').click();

	// Asserting the refusal ARRIVES, not that the confirmation is absent: an
	// absence assertion is satisfied the instant it is evaluated, before the
	// form response has landed, so it passes whatever the server did.
	await expect(page.getByTestId('resume-throttled')).toBeVisible();
});

test("signing back in by link ends the requester's earlier session", async ({ page, request }) => {
	const person = await upsertRequester(db, {
		email: `e2e-resume-earlier-${Date.now()}@acme.example`,
		name: 'E2E Person',
		company: 'Acme',
		locale: 'de'
	});
	const earlier = await createRequesterSession(db, { requesterId: person.id, ttlHours: 1 });
	const withEarlier = () =>
		request.get('/de/access', {
			headers: { cookie: `${REQUESTER_SESSION_COOKIE}=${earlier.token}` },
			maxRedirects: 0
		});
	expect((await withEarlier()).status()).toBe(200);

	await page.goto('/de/request?resume=1');
	await page.getByTestId('resume-email').fill(person.email);
	await page.getByTestId('resume-send').click();
	await expect(page.getByTestId('resume-submitted')).toBeVisible();
	const [queued] = await db
		.select({ payload: outboundEmail.payload })
		.from(outboundEmail)
		.where(eq(outboundEmail.to, person.email))
		.orderBy(desc(outboundEmail.createdAt))
		.limit(1);
	const token = new URL(
		String((queued?.payload as { url?: string } | null)?.url ?? '')
	).searchParams.get('token');
	expect(token).toBeTruthy();
	await page.goto(`/de/access/verify?token=${encodeURIComponent(token!)}`);
	await page.click('button[type="submit"]');
	await expect(page).toHaveURL(/\/de\/access$/);

	const after = await withEarlier();
	expect(after.status()).toBe(303);
	expect(after.headers()['location']).toMatch(/\/de\/request\?resume=1$/);
});
