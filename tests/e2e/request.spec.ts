import { randomUUID } from 'node:crypto';
import { desc, eq, inArray } from 'drizzle-orm';
import { requestTiers } from '../../src/lib/server/access/scope';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	auditEvent,
	document,
	documentCategory,
	documentTranslation,
	outboundEmail,
	rateLimit,
	requester
} from '../../src/lib/server/db/schema';
import { upsertRequester } from '../../src/lib/server/identity/requester';
import { rateLimitKey } from '../../src/lib/server/ratelimit';
import { expect, test, type Page } from './fixtures';
import { e2eOrigins } from '../setup/e2e-ports';
import { awaitHydration } from '../helpers/hydration';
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

async function fillAndSubmit(page: Page, email: string) {
	await page.goto('/de/request');
	// A value typed before hydration can be written over.
	await awaitHydration(page);
	await page.getByTestId('request-email').fill(email);
	await page.fill('input[name="name"]', 'E2E Person');
	await page.fill('input[name="company"]', 'Acme');
	await page.getByTestId('request-everything').check();
	await page.getByTestId('request-submit').click();
}

test('a visitor submits a request and is told to check their email', async ({ page }) => {
	await fillAndSubmit(page, `e2e-${Date.now()}@acme.example`);

	await expect(page.getByTestId('request-submitted')).toBeVisible();
});

test('a document titled in one language only stays chosen when the language is switched', async ({
	page
}) => {
	const suffix = randomUUID().slice(0, 8);
	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `one-language-${suffix}` })
		.returning({ id: documentCategory.id });
	const [doc] = await db
		.insert(document)
		.values({
			slug: `one-language-${suffix}`,
			categoryId: category!.id,
			tier: 'request',
			status: 'published'
		})
		.returning({ id: document.id });
	await db
		.insert(documentTranslation)
		.values({ documentId: doc!.id, locale: 'en', title: `Audit report ${suffix}` });
	try {
		await page.goto(`/en/request?document=${doc!.id}`);
		await awaitHydration(page);
		await page.getByTestId('locale-switch-de').click();
		await expect(page.locator('html')).toHaveAttribute('lang', 'de');

		await expect(page.getByTestId(`request-document-one-language-${suffix}`)).toBeChecked();
		await expect(page.locator('[lang="en"]', { hasText: `Audit report ${suffix}` })).toBeVisible();
	} finally {
		await db.delete(document).where(eq(document.id, doc!.id));
		await db.delete(documentCategory).where(eq(documentCategory.id, category!.id));
	}
});

test('switching the language changes the documents offered too', async ({ page }) => {
	const suffix = randomUUID().slice(0, 8);
	const [category] = await db
		.insert(documentCategory)
		.values({ slug: `switch-${suffix}` })
		.returning({ id: documentCategory.id });
	const [doc] = await db
		.insert(document)
		.values({
			slug: `switch-${suffix}`,
			categoryId: category!.id,
			tier: 'request',
			status: 'published'
		})
		.returning({ id: document.id });
	await db.insert(documentTranslation).values([
		{ documentId: doc!.id, locale: 'de', title: `Prüfbericht ${suffix}` },
		{ documentId: doc!.id, locale: 'en', title: `Audit report ${suffix}` }
	]);
	try {
		await page.goto('/de/request');
		await awaitHydration(page);
		await expect(page.locator('main')).toContainText(`Prüfbericht ${suffix}`);

		await page.getByTestId('locale-switch-en').click();
		await expect(page.locator('html')).toHaveAttribute('lang', 'en');
		await expect(page.locator('main')).toContainText(`Audit report ${suffix}`);
	} finally {
		await db.delete(document).where(eq(document.id, doc!.id));
		await db.delete(documentCategory).where(eq(documentCategory.id, category!.id));
	}
});

test('the request form sets no cookie', async ({ page, context }) => {
	await page.goto('/de/request');
	expect(await context.cookies()).toHaveLength(0);

	await fillAndSubmit(page, `e2e-cookie-${Date.now()}@acme.example`);
	expect(await context.cookies()).toHaveLength(0);
});

test.describe('the response says nothing about the address', () => {
	// Without scripts, so what is compared is the server's own rendering.
	test.use({ javaScriptEnabled: false });

	async function submittedMain(page: Page, email: string) {
		await fillAndSubmit(page, email);
		await expect(page.getByTestId('request-submitted')).toBeVisible();
		return page.locator('main').innerHTML();
	}

	test('an unseen and an already-seen email produce the same markup', async ({ page }) => {
		const email = `e2e-dup-${Date.now()}@acme.example`;

		const first = await submittedMain(page, email);
		const second = await submittedMain(page, email);

		expect(second).toBe(first);
	});

	test('a known and an unknown email differ only in the address typed', async ({ page }) => {
		// The page repeats the typed address, so each becomes one placeholder. Equal lengths, so the
		// response's length can be compared too.
		const stamp = Date.now();
		const known = await upsertRequester(db, {
			email: `e2e-known-${stamp}@acme.example`,
			name: 'E2E Person',
			company: 'Acme',
			locale: 'de'
		});
		const unknown = `e2e-nobdy-${stamp}@acme.example`;
		expect(unknown.length).toBe(known.email.length);

		try {
			const forKnown = await submittedMain(page, known.email);
			const forUnknown = await submittedMain(page, unknown);

			expect(forKnown).toContain(known.email);
			expect(forKnown.replaceAll(known.email, '{address}')).toBe(
				forUnknown.replaceAll(unknown, '{address}')
			);
		} finally {
			const emails = [known.email, unknown];
			await db.delete(accessRequest).where(inArray(accessRequest.submittedEmail, emails));
			await db.delete(outboundEmail).where(inArray(outboundEmail.to, emails));
			await db.delete(requester).where(eq(requester.id, known.id));
		}
	});
});

test('a document value that is not an id is a refused choice, not a server error', async ({
	request
}) => {
	const email = `e2e-notid-${Date.now()}@acme.example`;
	const response = await request.post('/en/request?/request', {
		headers: { origin: e2eOrigins().preview, accept: 'text/html' },
		form: { documents: 'not-a-uuid', email, name: 'E2E Person', company: 'Acme' }
	});

	expect(response.status()).toBe(400);
	expect(await response.text()).toContain('data-testid="request-error-scope"');
	expect(
		await db.select().from(accessRequest).where(eq(accessRequest.submittedEmail, email))
	).toHaveLength(0);
	expect(
		await db
			.select()
			.from(rateLimit)
			.where(eq(rateLimit.key, rateLimitKey('request:email', email)))
	).toHaveLength(0);
});

test('a purpose that is too long is refused with a reason, and the text is kept', async ({
	request
}) => {
	const email = `e2e-long-${Date.now()}@acme.example`;
	const response = await request.post('/en/request?/request', {
		headers: { origin: e2eOrigins().preview, accept: 'text/html' },
		form: {
			everything: 'on',
			email,
			name: 'E2E Person',
			company: 'Acme',
			justification: 'x'.repeat(2001)
		}
	});

	expect(response.status()).toBe(400);
	const html = await response.text();
	expect(html).toContain('Maximum 2,000 characters.');
	expect(html).toContain('x'.repeat(2001));
	expect(
		await db.select().from(accessRequest).where(eq(accessRequest.submittedEmail, email))
	).toHaveLength(0);
});

test('a name past the bound is refused with its length named', async ({ request }) => {
	const email = `e2e-long-name-${Date.now()}@acme.example`;
	const response = await request.post('/en/request?/request', {
		headers: { origin: e2eOrigins().preview, accept: 'text/html' },
		form: { everything: 'on', email, name: 'n'.repeat(201), company: 'Acme' }
	});

	expect(response.status()).toBe(400);
	expect(await response.text()).toContain('Maximum 200 characters.');
	expect(
		await db.select().from(accessRequest).where(eq(accessRequest.submittedEmail, email))
	).toHaveLength(0);
});

test('the form is cacheable; every answer to a submission is private', async ({ request }) => {
	const page = await request.get('/en/request');
	expect(page.headers()['cache-control']).toBe('public, max-age=0, s-maxage=60, must-revalidate');

	const email = `e2e-private-${Date.now()}@acme.example`;
	const form = { everything: 'on', email, name: 'E2E Person', company: 'Acme' };
	const origin = e2eOrigins().preview;
	try {
		const native = await request.post('/en/request?/request', {
			headers: { origin, accept: 'text/html' },
			form
		});
		expect(native.status()).toBe(200);
		expect(await native.text()).toContain(email);
		expect(native.headers()['cache-control']).toBe('private, no-store');

		const enhanced = await request.post('/en/request?/request', {
			headers: { origin, accept: 'application/json', 'x-sveltekit-action': 'true' },
			form
		});
		expect(await enhanced.text()).toContain(email);
		expect(enhanced.headers()['cache-control']).toBe('private, no-store');

		const resume = await request.post('/en/request?/resume', {
			headers: { origin, accept: 'text/html' },
			form: { email }
		});
		expect(resume.status()).toBe(200);
		expect(resume.headers()['cache-control']).toBe('private, no-store');
	} finally {
		await db.delete(accessRequest).where(eq(accessRequest.submittedEmail, email));
		await db.delete(outboundEmail).where(eq(outboundEmail.to, email));
	}
});

test('the request form is indexable, with a canonical URL and its alternates', async ({ page }) => {
	await page.goto('/de/request');

	// `noindex` suppresses the canonical link, so its arrival is what proves the page indexable.
	await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/de\/request$/);
	await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute(
		'href',
		/\/en\/request$/
	);
	await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
});

test('a malformed email is rejected without claiming anything was sent', async ({ page }) => {
	await page.goto('/de/request');
	await awaitHydration(page);
	await page.getByTestId('request-email').evaluate((node) => node.removeAttribute('type'));

	await page.getByTestId('request-email').fill('not-an-email');
	await page.fill('input[name="name"]', 'E2E Person');
	await page.fill('input[name="company"]', 'Acme');
	await page.getByTestId('request-everything').check();
	await page.getByTestId('request-submit').click();

	await expect(page.getByTestId('request-email')).toHaveAccessibleDescription(
		/gültige E-Mail-Adresse/
	);
	await expect(page.getByTestId('request-submitted')).toHaveCount(0);
});

test('an address longer than a mail server accepts is refused on the field', async ({ page }) => {
	await page.goto('/de/request');
	await awaitHydration(page);

	await page.getByTestId('request-email').fill(`long@${'a.'.repeat(300)}example`);
	await page.fill('input[name="name"]', 'E2E Person');
	await page.fill('input[name="company"]', 'Acme');
	await page.getByTestId('request-everything').check();
	await page.getByTestId('request-submit').click();

	await expect(page.getByTestId('request-email')).toHaveAccessibleDescription(
		/gültige E-Mail-Adresse/
	);
});

test('a submission queues exactly one verification mail, in the page locale', async ({ page }) => {
	const email = `e2e-queue-${Date.now()}@acme.example`;
	await fillAndSubmit(page, email);
	await expect(page.getByTestId('request-submitted')).toBeVisible();

	const queued = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email));

	expect(queued).toHaveLength(1);
	expect(queued[0]!.template).toBe('verify_request');
	expect(queued[0]!.locale).toBe('de');
	expect(JSON.stringify(queued[0]!.payload)).toMatch(/\/de\/access\/verify\?token=/);
});

test('a submission records an audit event carrying no personal data', async ({ page }) => {
	const email = `e2e-audit-${Date.now()}@acme.example`;
	await fillAndSubmit(page, email);
	await expect(page.getByTestId('request-submitted')).toBeVisible();

	const [event] = await db
		.select()
		.from(auditEvent)
		.where(eq(auditEvent.action, 'access_request.submitted'))
		.orderBy(desc(auditEvent.seq))
		.limit(1);

	expect(event).toBeDefined();
	expect(event!.actorType).toBe('system');
	expect(event!.actorId).toBeNull();

	const meta = JSON.stringify(event!.meta);
	expect(meta).not.toContain(email);
	expect(meta).not.toContain('Acme');
	expect(meta).not.toContain('E2E Person');
});

test('an unverified request holds the submission and names no requester', async ({ page }) => {
	const email = `e2e-row-${Date.now()}@acme.example`;
	await fillAndSubmit(page, email);
	await expect(page.getByTestId('request-submitted')).toBeVisible();

	const [row] = await db
		.select()
		.from(accessRequest)
		.where(eq(accessRequest.submittedEmail, email));

	expect(row).toBeDefined();
	expect(row!.status).toBe('unverified');
	expect(row!.requesterId).toBeNull();
	expect(await requestTiers(db, row!.id)).toEqual(['nda', 'request']);
});

test('the submission limiter refuses a flood to one address', async ({ page, clientAddress }) => {
	// The sixth exceeds both limiters; the email one answers because it is consumed first.
	const email = `e2e-flood-${Date.now()}@acme.example`;

	for (let i = 0; i < 5; i++) {
		await fillAndSubmit(page, email);
		await expect(page.getByTestId('request-submitted')).toBeVisible();
	}

	// Enhanced on purpose: a native refusal loads afresh, so nothing would have to move focus.
	await page.goto('/de/request');
	await awaitHydration(page);
	await page.getByTestId('request-email').fill(email);
	await page.fill('input[name="name"]', 'E2E Person');
	await page.fill('input[name="company"]', 'Acme');
	await page.getByTestId('request-everything').check();
	await page.getByTestId('request-submit').click();

	await expect(page.getByTestId('request-submitted')).toHaveCount(0);
	await expect(page.getByText(/Zu viele Anfragen|Too many requests/)).toBeVisible();
	await expect(page.getByTestId('request-throttled')).toBeFocused();

	// Present only if ADDRESS_HEADER reached the server: otherwise it sits under the address every
	// worker shares.
	const bucket = async (key: string) => {
		const [row] = await db.select().from(rateLimit).where(eq(rateLimit.key, key));
		return row?.count;
	};

	expect(await bucket(rateLimitKey('request:email', email))).toBe(6);
	expect(await bucket(rateLimitKey('request:ip', clientAddress))).toBe(5);
});
