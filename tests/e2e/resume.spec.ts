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
	await expect(page.getByRole('heading', { level: 1 })).toHaveText(
		'Melden Sie sich an, um Ihre Dokumente zu sehen'
	);
	await expect(page.getByTestId('resume-notice')).toContainText(
		'Eine neue Anfrage ist dann nicht nötig. Andernfalls können Sie unten Zugang anfragen.'
	);
	await expect(page.locator('main')).not.toContainText('abgelaufen');
	const top = async (locator: Locator) => (await locator.boundingBox())!.y;
	expect(await top(page.getByTestId('request-steps'))).toBeGreaterThan(
		await top(page.getByTestId('resume-send'))
	);
});

test('the request page carries no such notice when it was not a redirect', async ({ page }) => {
	await page.goto('/de/request');

	await expect(page.getByTestId('request-submit')).toBeVisible();
	await expect(page.getByTestId('resume-notice')).toHaveCount(0);
});

test('a known and an unknown address produce the same response', async ({ page }) => {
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

	expect(first).toContain(known.email);
	expect(second.replaceAll(unknown, '{address}')).toBe(first.replaceAll(known.email, '{address}'));
});

test('the resume form sets no cookie', async ({ page, context }) => {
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

	const link = new URL((queued?.payload as { url: string }).url);
	await page.goto(link.pathname + link.search);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Bei Ihren Dokumenten anmelden');
	await expect(page.getByTestId('verify-confirm')).toHaveText('Anmelden');
	await page.click('button[type="submit"]');

	await expect(page).toHaveURL(/\/de\/access$/);
	await expect(page.getByTestId('access-identity')).toBeVisible();
	await expect(page.getByTestId('access-confirmed')).toHaveCount(0);
});

test('an unknown address still spends the budget, so the form cannot be used to probe', async ({
	page
}) => {
	for (let i = 0; i < 5; i++) {
		await page.goto('/de/request?resume=1');
		await page.getByTestId('resume-email').fill(`e2e-resume-probe-${i}-${Date.now()}@acme.example`);
		await page.getByTestId('resume-send').click();
		await expect(page.getByTestId('resume-submitted')).toBeVisible();
	}

	await page.goto('/de/request?resume=1');
	await page.getByTestId('resume-email').fill(`e2e-resume-probe-6-${Date.now()}@acme.example`);
	await page.getByTestId('resume-send').click();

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

test('a refused address keeps the sign-in page and what was typed', async ({ page }) => {
	await page.goto('/en/request?resume=1');
	await page.getByTestId('resume-email').fill('jan@acme');
	await page.getByTestId('resume-send').click();

	await expect(page.getByTestId('resume-email')).toHaveAttribute('aria-invalid', 'true');
	await expect(page.getByTestId('resume-notice')).toBeVisible();
	await expect(page.getByTestId('resume-email')).toHaveValue('jan@acme');
});
