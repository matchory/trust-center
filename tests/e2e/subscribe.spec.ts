import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { eq, sql } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { subscription } from '../../src/lib/server/db/schema';
import { lastMailUrl } from '../helpers/db';
import { cleanupPortal, seedPortal, type PortalSeed } from '../helpers/portal';
import { awaitHydration } from '../helpers/hydration';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set — see .env.example');

let db: Db;
let closeDb: () => Promise<void>;
let seed: PortalSeed | undefined;

// A topic is offered only while the portal shows what it is about, so every
// case here needs a document, a subprocessor, a certification and an update
// published. Its own, with fresh slugs: what other files publish is theirs.
test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	seed = await seedPortal(db);
});

test.afterAll(async () => {
	try {
		if (seed) await cleanupPortal(db, seed);
	} finally {
		await closeDb();
	}
});

// Every case below waits for hydration before touching the subscribe form:
// a field filled first is written over when Svelte claims the tree, and the
// submit then goes out with an empty address (see tests/helpers/hydration.ts).
// It failed that way once in a loaded full run and never alone.
const TOPICS = ['document', 'subprocessor', 'certification', 'advisory'] as const;

/**
 * Every topic starts selected, so a test that wants a narrower subscription
 * says exactly which ones it keeps instead of relying on an empty form.
 */
async function chooseOnly(page: Page, prefix: string, keep: readonly (typeof TOPICS)[number][]) {
	for (const topic of TOPICS) {
		const box = page.getByTestId(`${prefix}-topic-${topic}`);
		if (keep.includes(topic)) await box.check();
		else await box.uncheck();
	}
}

test('subscribe, confirm, manage, unsubscribe', async ({ page }) => {
	const email = `e2e-${Date.now()}@example.test`;

	await page.goto('/de/subscribe');
	await awaitHydration(page);
	await page.getByTestId('subscribe-email').fill(email);
	await chooseOnly(page, 'subscribe', ['advisory']);
	await page.getByTestId('subscribe-submit').click();
	await expect(page.getByTestId('subscribe-submitted')).toBeVisible();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Prüfen Sie Ihr Postfach');

	const confirmUrl = await lastMailUrl(db, email, 'subscription_confirm');

	// P4.3, and the assertion that would catch a future refactor turning this
	// page back into a mutation: a mail scanner's GET must confirm nothing.
	await page.goto(confirmUrl);
	let [row] = await db.select().from(subscription).where(eq(subscription.email, email));
	expect(row?.confirmedAt, 'a GET must not confirm').toBeNull();

	await expect(page.getByTestId('confirm-submit')).toHaveText('Abonnement bestätigen');
	await page.getByTestId('confirm-submit').click();
	await expect(page.getByTestId('confirm-done')).toBeVisible();
	[row] = await db.select().from(subscription).where(eq(subscription.email, email));
	expect(row?.confirmedAt).not.toBeNull();

	// Subscribing again is how a subscriber gets a manage link outside a notice.
	await page.goto('/de/subscribe');
	await awaitHydration(page);
	await page.getByTestId('subscribe-email').fill(email);
	await page.getByTestId('subscribe-submit').click();
	await expect(page.getByTestId('subscribe-submitted')).toBeVisible();
	const manageUrl = await lastMailUrl(db, email, 'subscription_already');
	const manageToken = new URL(manageUrl).searchParams.get('token')!;
	// F-21: the database holds the link's digest, never the link.
	const stored = await db.execute(
		sql`SELECT row_to_json(t)::text AS row FROM subscription_manage_token t WHERE t.subscription_id = ${row!.id}`
	);
	expect(stored).toHaveLength(1);
	expect(JSON.stringify(stored)).not.toContain(manageToken);

	await page.goto(manageUrl);
	await expect(page.getByTestId('manage-topic-advisory')).toBeChecked();

	// Spec §10.3's no-cookie guarantee, pinned here rather than in
	// security.spec.ts's path loop: that loop asserts a 200, and a tokenless
	// manage URL 404s — this is the one place the page actually renders with a
	// valid token, which is the case worth guarding.
	expect(await page.context().cookies(), 'the manage page must set no cookie').toHaveLength(0);

	await expect(page.getByTestId('manage-topic-document')).not.toBeChecked();
	// The unsubscribe button says what it does, and is not the page's main button.
	await expect(page.getByTestId('manage-unsubscribe')).toHaveText('Abbestellen');

	await page.getByTestId('manage-topic-document').check();
	await page.getByTestId('manage-save').click();
	// The save says it took, rather than redrawing the same page in silence.
	await expect(page.getByTestId('manage-saved')).toHaveText('Ihre Änderungen sind gespeichert.');
	await expect(page.getByTestId('manage-topic-document')).toBeChecked();
	// Said once: the marker leaves the address, so a reload does not repeat it.
	await expect(page).not.toHaveURL(/saved=1/);
	await page.reload();
	await expect(page.getByTestId('manage-topic-document')).toBeChecked();
	await expect(page.getByTestId('manage-saved')).toHaveCount(0);

	// The same rule as the subscribe form: a save with no topics is refused
	// rather than silently treated as an unsubscribe (spec §5).
	await page.getByTestId('manage-topic-advisory').uncheck();
	await page.getByTestId('manage-topic-document').uncheck();
	await page.getByTestId('manage-save').click();
	[row] = await db.select().from(subscription).where(eq(subscription.email, email));
	expect(row, 'an empty save must not delete the row').toBeTruthy();

	await page.goto(manageUrl);
	// A GET on the manage page must not unsubscribe either.
	[row] = await db.select().from(subscription).where(eq(subscription.email, email));
	expect(row, 'a GET must not unsubscribe').toBeTruthy();

	await page.getByTestId('manage-unsubscribe').click();
	await expect(page.getByTestId('manage-gone')).toBeVisible();
	const remaining = await db.select().from(subscription).where(eq(subscription.email, email));
	expect(remaining).toHaveLength(0);
	// Leaving took one click, so the way back is right there.
	await expect(page.getByTestId('manage-subscribe-again')).toHaveAttribute('href', '/de/subscribe');

	// The old link from a mail: said for what it is, still a 404, and the same
	// answer a token that never existed gets.
	for (const url of [manageUrl, '/de/subscribe/manage?token=no-such-token']) {
		const response = await page.goto(url);
		expect(response?.status(), url).toBe(404);
		await expect(page.getByRole('heading', { level: 1 })).toHaveText(
			'Dieser Link funktioniert nicht mehr'
		);
		await expect(page.getByTestId('manage-subscribe-again')).toHaveAttribute(
			'href',
			'/de/subscribe'
		);
	}
});

test('the form names its two groups, preselects every topic and says what happens', async ({
	page
}) => {
	await page.goto('/en/subscribe');
	await awaitHydration(page);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Subscribe to updates');

	const topics = page.getByRole('group', { name: 'Topics', exact: true });
	await expect(topics.getByRole('checkbox')).toHaveCount(4);
	// Named once, by the group: a region of the same name around it was a
	// second announcement of the same words on the way in.
	await expect(page.getByRole('region', { name: 'Topics', exact: true })).toHaveCount(0);
	for (const topic of TOPICS) {
		await expect(page.getByTestId(`subscribe-topic-${topic}`)).toBeChecked();
	}
	// Plural, as topics: one subscribes to documents, not to "Document".
	await expect(topics).toContainText('Documents');
	await expect(topics).toContainText('Security advisories');
	await expect(topics).toContainText('New documents and new versions.');
	await expect(topics).toContainText('Subprocessors added, replaced or removed.');
	await expect(topics).toContainText('When something may require action on your side.');

	await expect(page.getByRole('heading', { level: 2, name: 'Email', exact: true })).toBeVisible();
	await expect(page.getByTestId('subscribe-email')).toHaveAccessibleDescription(
		'Used only for these notifications.'
	);
	await expect(page.locator('main')).toContainText(
		'We email this address first, so nobody can subscribe someone else. Every notification includes a link to change your topics or unsubscribe.'
	);
	await expect(page.getByTestId('subscribe-submit')).toHaveText('Subscribe');
	expect(await page.context().cookies()).toHaveLength(0);
});

test('a bad address is refused beside the field and the other choices survive', async ({
	page
}) => {
	await page.goto('/en/subscribe');
	await awaitHydration(page);
	// The browser would stop an address it can see is wrong; the server's
	// refusal is what is under test.
	await page.locator('form').evaluate((form) => ((form as HTMLFormElement).noValidate = true));
	await chooseOnly(page, 'subscribe', ['advisory', 'document']);
	const email = page.getByTestId('subscribe-email');
	await email.fill('not-an-email');
	await page.getByTestId('subscribe-submit').click();

	// Awaited as something that arrives, then the choices are read.
	await expect(email).toHaveAccessibleDescription(/Please enter a valid email address\./);
	await expect(email).toHaveAttribute('aria-invalid', 'true');
	await expect(page.getByTestId('subscribe-topic-advisory')).toBeChecked();
	await expect(page.getByTestId('subscribe-topic-certification')).not.toBeChecked();
	await expect(page.getByTestId('subscribe-submitted')).toHaveCount(0);
});

test.describe('without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	test('a refused submit redraws the form with the choices and the address as typed', async ({
		page
	}) => {
		// Passes the browser's own check, which script-less cannot be switched off,
		// and fails the server's (no dot in the domain).
		const typed = `x${Date.now()}@localhost`;
		await page.goto('/en/subscribe');
		await awaitHydration(page);
		await page.getByTestId('subscribe-topic-document').uncheck();
		await page.getByTestId('subscribe-topic-advisory').uncheck();
		await page.getByTestId('subscribe-email').fill(typed);
		await page.getByTestId('subscribe-submit').click();
		await expect(page.getByTestId('subscribe-email')).toHaveAccessibleDescription(
			/Please enter a valid email address\./
		);
		await expect(page.getByTestId('subscribe-topic-document')).not.toBeChecked();
		await expect(page.getByTestId('subscribe-topic-advisory')).not.toBeChecked();
		await expect(page.getByTestId('subscribe-topic-subprocessor')).toBeChecked();
		await expect(page.getByTestId('subscribe-topic-certification')).toBeChecked();
		await expect(page.getByTestId('subscribe-email')).toHaveValue(typed);
		// A refusal creates nothing.
		expect(await db.select().from(subscription).where(eq(subscription.email, typed))).toHaveLength(
			0
		);
	});
});

test('choosing no topic is refused beside the topics', async ({ page }) => {
	await page.goto('/en/subscribe');
	await awaitHydration(page);
	await chooseOnly(page, 'subscribe', []);
	await page.getByTestId('subscribe-email').fill(`e2e-none-${Date.now()}@example.test`);
	await page.getByTestId('subscribe-submit').click();
	// The refusal is tied to the group it is about, not merely drawn near it.
	await expect(
		page.getByRole('group', { name: 'Topics', exact: true })
	).toHaveAccessibleDescription(/Please choose at least one topic\./);
	await expect(page.getByTestId('subscribe-submitted')).toHaveCount(0);
});

test('reads in German with the formal address', async ({ page }) => {
	await page.goto('/de/subscribe');
	await awaitHydration(page);
	await expect(page.getByRole('group', { name: 'Themen', exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { level: 2, name: 'E-Mail', exact: true })).toBeVisible();
	await expect(page.getByTestId('subscribe-submit')).toHaveText('Abonnieren');
});

// The outcome-parity property, probed with a malformed body rather than the
// happy path. Task 6's review found a live enumeration oracle here: duplicate
// topic values passed validation, hit `subscription_topic`'s composite primary
// key, and 500'd — but ONLY on the created/resent paths, because the `already`
// branch returns before touching topics. A confirmed subscriber therefore
// answered 200 where every other address answered 500. The schema now dedupes;
// this is the test that would have caught it, and the one that stops it coming
// back.
test('a malformed topic set cannot distinguish one address from another', async ({
	request,
	baseURL
}) => {
	// Posted directly rather than through the form: a browser cannot produce a
	// duplicate checkbox value. SvelteKit's CSRF protection is origin-header
	// based and an APIRequestContext sends none, so it is set explicitly.
	const post = (email: string) =>
		request.post('/de/subscribe', {
			headers: { origin: baseURL!, 'content-type': 'application/x-www-form-urlencoded' },
			data: `email=${encodeURIComponent(email)}&topics=document&topics=document`
		});

	const response = await post(`e2e-dup-${Date.now()}@example.test`);
	// A crafted body must not crash the route. Before the fix this raised 23505
	// on the composite primary key and surfaced as a 500 — which is precisely
	// what made the confirmed case, which never reaches that insert, distinguishable.
	expect(response.status(), 'a duplicate topic value must not 500').toBeLessThan(500);
});

// P4.4 and P4.16 together: the confirmed case must look identical to the other
// two, and the mail it sends must carry a link that actually authenticates —
// which is exactly what a future move back to hashed token storage would
// break, and break silently, since the mail would still be queued and still
// contain a URL.
test('re-subscribing a confirmed address changes nothing and mails a working manage link', async ({
	page
}) => {
	const email = `e2e-again-${Date.now()}@example.test`;

	await page.goto('/de/subscribe');
	await awaitHydration(page);
	await page.getByTestId('subscribe-email').fill(email);
	await chooseOnly(page, 'subscribe', ['advisory']);
	await page.getByTestId('subscribe-submit').click();
	// use:enhance submits by fetch, not navigation, so click() resolves before
	// the mail is queued unless something waits for the re-render it causes —
	// without this, the DB read below races the submission.
	await expect(page.getByTestId('subscribe-submitted')).toBeVisible();
	await page.goto(await lastMailUrl(db, email, 'subscription_confirm'));
	await page.getByTestId('confirm-submit').click();
	await expect(page.getByTestId('confirm-done')).toBeVisible();

	// Submit again, with different topics. The browser must not be able to tell
	// this case from the first, and the topics must not move.
	await page.goto('/de/subscribe');
	await awaitHydration(page);
	await page.getByTestId('subscribe-email').fill(email);
	await chooseOnly(page, 'subscribe', ['document']);
	await page.getByTestId('subscribe-submit').click();
	await expect(page.getByTestId('subscribe-submitted')).toBeVisible();

	await page.goto(await lastMailUrl(db, email, 'subscription_already'));
	await expect(page.getByTestId('manage-topic-advisory')).toBeChecked();
	await expect(page.getByTestId('manage-topic-document')).not.toBeChecked();

	const [row] = await db.select().from(subscription).where(eq(subscription.email, email));
	await db.delete(subscription).where(eq(subscription.id, row!.id));
});
