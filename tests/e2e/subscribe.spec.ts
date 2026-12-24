import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { eq, sql } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { subscription } from '../../src/lib/server/db/schema';
import {
	issueManageToken,
	subscribe,
	subscriptionByManageToken
} from '../../src/lib/server/subscriptions';
import { lastMailUrl } from '../helpers/db';
import { cleanupPortal, seedPortal, type PortalSeed } from '../helpers/portal';
import { awaitHydration, gotoBeforeScripts } from '../helpers/hydration';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set — see .env.example');

let db: Db;
let closeDb: () => Promise<void>;
let seed: PortalSeed | undefined;

// A topic is offered only while the portal shows what it is about.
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

// Every case waits for hydration first: a field filled earlier is written over when Svelte claims
// the tree.
const TOPICS = ['document', 'subprocessor', 'certification', 'advisory'] as const;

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

	await page.goto(confirmUrl);
	let [row] = await db.select().from(subscription).where(eq(subscription.email, email));
	expect(row?.confirmedAt, 'a GET must not confirm').toBeNull();

	await expect(page.getByTestId('confirm-submit')).toHaveText('Abonnement bestätigen');
	await page.getByTestId('confirm-submit').click();
	await expect(page.getByTestId('confirm-done')).toBeVisible();
	[row] = await db.select().from(subscription).where(eq(subscription.email, email));
	expect(row?.confirmedAt).not.toBeNull();

	await page.goto('/de/subscribe');
	await awaitHydration(page);
	await page.getByTestId('subscribe-email').fill(email);
	await page.getByTestId('subscribe-submit').click();
	await expect(page.getByTestId('subscribe-submitted')).toBeVisible();
	const manageUrl = await lastMailUrl(db, email, 'subscription_already');
	const manageToken = new URL(manageUrl).searchParams.get('token')!;
	const stored = await db.execute(
		sql`SELECT row_to_json(t)::text AS row FROM subscription_manage_token t WHERE t.subscription_id = ${row!.id}`
	);
	expect(stored).toHaveLength(1);
	expect(JSON.stringify(stored)).not.toContain(manageToken);

	await page.goto(manageUrl);
	await expect(page.getByTestId('manage-topic-advisory')).toBeChecked();

	expect(await page.context().cookies(), 'the manage page must set no cookie').toHaveLength(0);

	await expect(page.getByTestId('manage-topic-document')).not.toBeChecked();
	await expect(page.getByTestId('manage-unsubscribe')).toHaveText('Abbestellen');

	await page.getByTestId('manage-topic-document').check();
	await page.getByTestId('manage-save').click();
	await expect(page.getByTestId('manage-saved')).toHaveText('Ihre Änderungen sind gespeichert.');
	await expect(page.getByTestId('manage-topic-document')).toBeChecked();

	await page.getByTestId('manage-topic-advisory').uncheck();
	await page.getByTestId('manage-topic-document').uncheck();
	await page.getByTestId('manage-save').click();
	await expect(page.getByText('Bitte wählen Sie mindestens ein Thema')).toBeVisible();
	await expect(page.getByTestId('manage-saved')).toHaveCount(0);
	await expect(page).not.toHaveURL(/saved=1/);
	await page.reload();
	await expect(page.getByTestId('manage-topic-document')).toBeChecked();
	await expect(page.getByTestId('manage-saved')).toHaveCount(0);

	await page.getByTestId('manage-topic-advisory').uncheck();
	await page.getByTestId('manage-topic-document').uncheck();
	await page.getByTestId('manage-save').click();
	[row] = await db.select().from(subscription).where(eq(subscription.email, email));
	expect(row, 'an empty save must not delete the row').toBeTruthy();

	await page.goto(manageUrl);
	[row] = await db.select().from(subscription).where(eq(subscription.email, email));
	expect(row, 'a GET must not unsubscribe').toBeTruthy();

	await page.getByTestId('manage-unsubscribe').click();
	await expect(page.getByTestId('manage-gone')).toBeVisible();
	const remaining = await db.select().from(subscription).where(eq(subscription.email, email));
	expect(remaining).toHaveLength(0);
	await expect(page.getByTestId('manage-subscribe-again')).toHaveAttribute('href', '/de/subscribe');

	for (const url of [manageUrl, '/de/subscribe/manage?token=no-such-token']) {
		const response = await page.goto(url);
		expect(response?.status(), url).toBe(404);
		await expect(page.getByRole('heading', { level: 1 })).toHaveText(
			'Dieser Link funktioniert nicht'
		);
		await expect(page.getByTestId('portal-error')).toContainText(
			'Möglicherweise ist er unvollständig, oder das Abonnement besteht nicht mehr.'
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
	await expect(page.getByRole('region', { name: 'Topics', exact: true })).toHaveCount(0);
	for (const topic of TOPICS) {
		await expect(page.getByTestId(`subscribe-topic-${topic}`)).toBeChecked();
	}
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
	await page.locator('form').evaluate((form) => ((form as HTMLFormElement).noValidate = true));
	await chooseOnly(page, 'subscribe', ['advisory', 'document']);
	const email = page.getByTestId('subscribe-email');
	await email.fill('not-an-email');
	await page.getByTestId('subscribe-submit').click();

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
		// Passes the browser's own check, which cannot be switched off without scripts, and fails the
		// server's: no dot in the domain.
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
		expect(await db.select().from(subscription).where(eq(subscription.email, typed))).toHaveLength(
			0
		);
	});

	test('confirming, changing topics and unsubscribing work, and no topic is refused', async ({
		page
	}) => {
		const created = await subscribe(db, {
			origin: {},
			email: `e2e-nojs-${Date.now()}@example.test`,
			locale: 'en',
			topics: ['advisory']
		});
		if (created.kind === 'already') throw new Error('expected a new subscription');
		try {
			await page.goto(`/en/subscribe/confirm?token=${created.confirmToken}`);
			await page.getByTestId('confirm-submit').click();
			await expect(page.getByTestId('confirm-done')).toBeVisible();

			const { token } = (await issueManageToken(db, created.subscriptionId))!;

			await page.goto(`/en/subscribe/manage?token=${token}`);
			await page.getByTestId('manage-topic-advisory').uncheck();
			await page.getByTestId('manage-save').click();

			await expect(
				page.getByRole('group', { name: 'Topics', exact: true })
			).toHaveAccessibleDescription(/Please choose at least one topic\./);
			await expect(page.getByTestId('manage-topic-advisory')).not.toBeChecked();
			expect((await subscriptionByManageToken(db, token))?.topics).toEqual(['advisory']);

			await page.getByTestId('manage-topic-document').check();
			await page.getByTestId('manage-save').click();
			await expect(page.getByTestId('manage-saved')).toBeVisible();
			expect((await subscriptionByManageToken(db, token))?.topics).toEqual(['document']);

			await page.getByTestId('manage-unsubscribe').click();
			await expect(page.getByTestId('manage-gone')).toBeVisible();
			expect(await subscriptionByManageToken(db, token)).toBeNull();
		} finally {
			await db.delete(subscription).where(eq(subscription.id, created.subscriptionId));
		}
	});
});

test('choosing no topic is refused beside the topics', async ({ page }) => {
	await page.goto('/en/subscribe');
	await awaitHydration(page);
	await chooseOnly(page, 'subscribe', []);
	await page.getByTestId('subscribe-email').fill(`e2e-none-${Date.now()}@example.test`);
	await page.getByTestId('subscribe-submit').click();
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

// A failure only on the paths that store topics would tell a confirmed address from the rest.
test('a malformed topic set cannot distinguish one address from another', async ({
	request,
	baseURL
}) => {
	// Posted directly: a browser cannot send a duplicate checkbox value. The cross-site check wants
	// an Origin, which this context does not send.
	const post = (email: string) =>
		request.post('/de/subscribe', {
			headers: { origin: baseURL!, 'content-type': 'application/x-www-form-urlencoded' },
			data: `email=${encodeURIComponent(email)}&topics=document&topics=document`
		});

	const response = await post(`e2e-dup-${Date.now()}@example.test`);
	expect(response.status(), 'a duplicate topic value must not 500').toBeLessThan(500);
});

test('re-subscribing a confirmed address changes nothing and mails a working manage link', async ({
	page
}) => {
	const email = `e2e-again-${Date.now()}@example.test`;

	await page.goto('/de/subscribe');
	await awaitHydration(page);
	await page.getByTestId('subscribe-email').fill(email);
	await chooseOnly(page, 'subscribe', ['advisory']);
	await page.getByTestId('subscribe-submit').click();
	// `use:enhance` submits by fetch, so `click()` resolves before the mail is queued.
	await expect(page.getByTestId('subscribe-submitted')).toBeVisible();
	await page.goto(await lastMailUrl(db, email, 'subscription_confirm'));
	await page.getByTestId('confirm-submit').click();
	await expect(page.getByTestId('confirm-done')).toBeVisible();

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

test('a topic unticked before the page has hydrated stays unticked', async ({ page }) => {
	const hydrate = await gotoBeforeScripts(page, '/de/subscribe');
	await page.getByTestId('subscribe-topic-document').uncheck();
	await hydrate();

	await expect(page.getByTestId('subscribe-topic-advisory')).toBeChecked();
	await expect(page.getByTestId('subscribe-topic-document')).not.toBeChecked();
});
