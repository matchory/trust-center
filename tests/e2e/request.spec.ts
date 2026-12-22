import { desc, eq, inArray } from 'drizzle-orm';
import { requestTiers } from '../../src/lib/server/access/scope';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	auditEvent,
	outboundEmail,
	rateLimit,
	requester
} from '../../src/lib/server/db/schema';
import { upsertRequester } from '../../src/lib/server/identity/requester';
import { rateLimitKey } from '../../src/lib/server/ratelimit';
import { expect, test, type Page } from './fixtures';
import { awaitHydration } from '../helpers/hydration';
import { publishRequestableDocument } from '../helpers/access';

// The queue and the audit trail are the parts a browser cannot see, and they
// are the parts that matter: a request that renders a confirmation but queues
// no mail leaves the requester waiting forever. `DATABASE_URL` points at the
// suite's disposable database (tests/setup/e2e-db.ts).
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

// The submission limiter allows five per hour per client address, and this file
// submits about a dozen times. Nothing resets it: `./fixtures` gives every case
// its own address, so every case starts from an empty bucket and the reset that
// used to stand here — a delete of every spec's buckets — is gone with the flake
// it caused. The limiter's own coverage is in tests/integration/ratelimit.test.ts
// and in the case at the bottom of this file.

async function fillAndSubmit(page: Page, email: string) {
	await page.goto('/de/request');
	// Before hydration a typed value can be written over (see awaitHydration),
	// and the form then submits without it: CI saw this as a submission that
	// never reached the confirmation.
	await awaitHydration(page);
	await page.getByTestId('request-email').fill(email);
	await page.fill('input[name="name"]', 'E2E Person');
	await page.fill('input[name="company"]', 'Acme');
	// "Everything", not a named document: it is the one choice every deployment
	// offers whatever is published, so these cases need no document of their own.
	await page.getByTestId('request-everything').check();
	await page.getByTestId('request-submit').click();
}

test('a visitor submits a request and is told to check their email', async ({ page }) => {
	await fillAndSubmit(page, `e2e-${Date.now()}@acme.example`);

	await expect(page.getByTestId('request-submitted')).toBeVisible();
});

test('the request form sets no cookie', async ({ page, context }) => {
	// A public route. Only the gated /access subtree may set a cookie, and the
	// portal's "sets no cookies" guarantee has to survive this phase.
	await page.goto('/de/request');
	expect(await context.cookies()).toHaveLength(0);

	await fillAndSubmit(page, `e2e-cookie-${Date.now()}@acme.example`);
	expect(await context.cookies()).toHaveLength(0);
});

test.describe('the response says nothing about the address', () => {
	// Spec §9.1's enumeration resistance, asserted on the markup itself rather
	// than its text. Without JavaScript, so what is compared is the server's
	// own rendering of the action's result: the whole of <main>, which holds
	// the confirmation and the steps panel.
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
		// The page repeats the typed address, so two different addresses can
		// only be compared with each one replaced by the same placeholder. Equal
		// lengths as well, so not even the length of the response differs.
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
			// Only this case's two addresses. The requests take their scope and
			// their verification links with them; the requester its sign-in links.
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
		headers: { origin: 'http://localhost:4173', accept: 'text/html' },
		form: { documents: 'not-a-uuid', email, name: 'E2E Person', company: 'Acme' }
	});

	expect(response.status()).toBe(400);
	expect(await response.text()).toContain('data-testid="request-error-scope"');
	expect(
		await db.select().from(accessRequest).where(eq(accessRequest.submittedEmail, email))
	).toHaveLength(0);
	// Refused before the limiters: finding out nothing was chosen does not use
	// up one of the address's five tries. Read after the 400 has arrived.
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
	// Posted directly: the textarea's `maxlength` stops a browser, and this is
	// the answer for everything that gets past it. It used to redraw the form
	// with no message at all.
	const email = `e2e-long-${Date.now()}@acme.example`;
	const response = await request.post('/en/request?/request', {
		headers: { origin: 'http://localhost:4173', accept: 'text/html' },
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
	// Posted directly, past the input's `maxlength`: the watermark prints the name (F-27).
	const email = `e2e-long-name-${Date.now()}@acme.example`;
	const response = await request.post('/en/request?/request', {
		headers: { origin: 'http://localhost:4173', accept: 'text/html' },
		form: { everything: 'on', email, name: 'n'.repeat(201), company: 'Acme' }
	});

	expect(response.status()).toBe(400);
	expect(await response.text()).toContain('Maximum 200 characters.');
	expect(
		await db.select().from(accessRequest).where(eq(accessRequest.submittedEmail, email))
	).toHaveLength(0);
});

test('the form is cacheable; every answer to a submission is private', async ({ request }) => {
	// The GET's header is the one the page has always sent.
	const page = await request.get('/en/request');
	expect(page.headers()['cache-control']).toBe('public, max-age=0, s-maxage=60, must-revalidate');

	// Both shapes of answer carry the typed address: the page a native POST
	// renders, and the JSON an enhanced one receives.
	const email = `e2e-private-${Date.now()}@acme.example`;
	const form = { everything: 'on', email, name: 'E2E Person', company: 'Acme' };
	const origin = 'http://localhost:4173';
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

	// Presence first: the canonical link is what noindex used to suppress, so it
	// arriving is what proves the page is indexable, not the robots tag's absence.
	await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/de\/request$/);
	await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute(
		'href',
		/\/en\/request$/
	);
	await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
});

test('a malformed email is rejected without claiming anything was sent', async ({ page }) => {
	await page.goto('/de/request');
	// As in fillAndSubmit: typed before hydration, a value can be written over,
	// and a click can submit before the form's handler is attached.
	await awaitHydration(page);
	// Bypass the browser's own validation so the server's is what answers.
	await page.getByTestId('request-email').evaluate((node) => node.removeAttribute('type'));

	await page.getByTestId('request-email').fill('not-an-email');
	await page.fill('input[name="name"]', 'E2E Person');
	await page.fill('input[name="company"]', 'Acme');
	await page.getByTestId('request-everything').check();
	await page.getByTestId('request-submit').click();

	// The refusal arrives on the field; only then is the absence worth asserting.
	await expect(page.getByTestId('request-email')).toHaveAccessibleDescription(
		/gültige E-Mail-Adresse/
	);
	await expect(page.getByTestId('request-submitted')).toHaveCount(0);
});

test('an address longer than a mail server accepts is refused on the field', async ({ page }) => {
	await page.goto('/de/request');
	await awaitHydration(page);

	// Well formed, so length is the only thing refusing it: 300 one-letter
	// labels are a domain no mailbox can live under.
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
	// The page was German, so the mail is German.
	expect(queued[0]!.locale).toBe('de');
	// The link the requester will click, built from BASE_URL rather than the
	// request host, and carrying a token.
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
	// Nobody has proven they control that address yet, so the actor is the
	// system rather than a requester.
	expect(event!.actorType).toBe('system');
	expect(event!.actorId).toBeNull();

	// Spec §10 confines requester personal data to ip, ua, and actor_id.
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
	// "Everything" is the blanket the form offered as one checkbox per tier
	// before it named documents: both tiers, and no document.
	expect(await requestTiers(db, row!.id)).toEqual(['nda', 'request']);
});

test('the submission limiter refuses a flood to one address', async ({ page, clientAddress }) => {
	// One email, six times, from an address no other case uses. Both limiters
	// therefore stand at five and both would refuse the sixth — the *email* one
	// answers because the route consumes it first, which the counts below pin.
	const email = `e2e-flood-${Date.now()}@acme.example`;

	for (let i = 0; i < 5; i++) {
		await fillAndSubmit(page, email);
		await expect(page.getByTestId('request-submitted')).toBeVisible();
	}

	// Enhanced, on purpose: without script the refused page loads afresh and a
	// screen reader starts at the top; with it nothing moves unless the form
	// moves focus, and no field is wrong to move it to.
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

	// The buckets this case actually spent, and the guard on the isolation it
	// now relies on: the address one is found under *this case's* synthetic
	// address, which is only true if `ADDRESS_HEADER` reached the server under
	// test. Without that the row would sit under the loopback address every
	// worker shares — and this assertion is what says so, rather than the suite
	// quietly going back to one bucket and this case back to failing one run in
	// however many.
	const bucket = async (key: string) => {
		const [row] = await db.select().from(rateLimit).where(eq(rateLimit.key, key));
		return row?.count;
	};

	// Six: the refusal counted, which is what makes the limit a limit.
	expect(await bucket(rateLimitKey('request:email', email))).toBe(6);
	// Five, not six: the sixth submission never reached the address check.
	expect(await bucket(rateLimitKey('request:ip', clientAddress))).toBe(5);
});
