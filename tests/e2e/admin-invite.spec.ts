import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { inArray } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, requester } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
});

test.afterAll(async () => {
	await closeDb();
});

/**
 * `INVITE-BULK`. The invitation form takes several addresses; each is invited
 * or refused on its own, and the page answers with a line per address. The
 * backlog's warning was one paste mailing a document set to the wrong company,
 * so the form shows the pasted domains before the send and the invited ones
 * after it.
 */
test('several addresses are invited one by one, and the page says what happened to each', async ({
	page
}) => {
	const stamp = randomUUID().slice(0, 8);
	const first = `bulk-a-${stamp}@first-${stamp}.example`;
	const second = `bulk-b-${stamp}@second-${stamp}.example`;

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');

	await page.getByTestId('invite-email').fill(`${first}\n${second}, not-an-address`);
	// Before anything is sent: which companies this paste reaches.
	await expect(page.getByTestId('invite-preview')).toHaveText(
		`Recipients by domain: first-${stamp}.example (1), second-${stamp}.example (1)`
	);

	await page.getByTestId('invite-tier-request').check();
	await page.getByTestId('invite-send').click();

	const results = page.getByTestId('invite-results');
	await expect(results).toBeVisible();
	await expect(results).toContainText('2 invited, 1 not invited');
	await expect(page.getByTestId('invite-results-domains')).toHaveText(
		`Invited by domain: first-${stamp}.example (1), second-${stamp}.example (1)`
	);
	await expect(page.locator('[data-testid="invite-result"][data-status="invited"]')).toHaveCount(2);
	await expect(page.locator('[data-testid="invite-result"][data-status="refused"]')).toHaveText(
		/not-an-address\s*Not a valid email address\./
	);

	// One grant each, as two single invitations would have made.
	const people = await db
		.select({ id: requester.id })
		.from(requester)
		.where(inArray(requester.email, [first, second]));
	expect(people).toHaveLength(2);
	const grants = await db
		.select({ id: accessGrant.id })
		.from(accessGrant)
		.where(
			inArray(
				accessGrant.requesterId,
				people.map((row) => row.id)
			)
		);
	expect(grants).toHaveLength(2);
});

test('the send button says it is busy while an invitation is being sent', async ({ page }) => {
	// Fifty transactions take seconds, and a second click in that time would
	// send every invitation again. The answer is held back here so the state in
	// between can be looked at.
	const stamp = randomUUID().slice(0, 8);
	const addresses = [
		`slow-a-${stamp}@slow-${stamp}.example`,
		`slow-b-${stamp}@slow-${stamp}.example`
	];

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');

	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/admin/grants/new', async (route) => {
		if (route.request().method() !== 'POST') return route.continue();
		await held;
		await route.continue();
	});

	await page.getByTestId('invite-email').fill(addresses.join('\n'));
	await page.getByTestId('invite-tier-request').check();
	const send = page.getByTestId('invite-send');
	await send.click();
	// The pressed button is busy, not disabled: `disabled` would mute its fill
	// for the length of every send, the flash the guard exists to avoid. A second
	// click is refused by the guard, which is what the busy mark tells.
	await expect(send).toHaveAttribute('aria-busy', 'true');
	await expect(send).not.toHaveAttribute('disabled');

	release();
	await expect(page.getByTestId('invite-results')).toContainText('2 invited, 0 not invited');
	await expect(send).not.toHaveAttribute('aria-busy');

	const people = await db
		.select({ id: requester.id })
		.from(requester)
		.where(inArray(requester.email, addresses));
	expect(
		await db
			.select({ id: accessGrant.id })
			.from(accessGrant)
			.where(
				inArray(
					accessGrant.requesterId,
					people.map((row) => row.id)
				)
			)
	).toHaveLength(2);
});

test('more addresses than one form may send are refused before any is invited', async ({
	page
}) => {
	const stamp = randomUUID().slice(0, 8);
	const many = Array.from({ length: 51 }, (_, index) => `many-${index}@many-${stamp}.example`);

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');

	await page.getByTestId('invite-email').fill(many.join('\n'));
	await page.getByTestId('invite-tier-request').check();
	await page.getByTestId('invite-send').click();

	await expect(page.getByTestId('invite-error')).toHaveText('At most 50 addresses at a time.');
	expect(
		await db.select({ id: requester.id }).from(requester).where(inArray(requester.email, many))
	).toHaveLength(0);
});

test('a name with several addresses is refused rather than given to all of them', async ({
	page
}) => {
	const stamp = randomUUID().slice(0, 8);

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');

	await page
		.getByTestId('invite-email')
		.fill(`one-${stamp}@names-${stamp}.example\ntwo-${stamp}@names-${stamp}.example`);
	await page.getByTestId('invite-name').fill('Ingrid Invitee');
	await page.getByTestId('invite-tier-request').check();
	await page.getByTestId('invite-send').click();

	await expect(page.getByTestId('invite-error')).toHaveText(
		'A name can only be given when you invite one person. Leave it empty to invite several.'
	);
});

test('one address is still the single invitation, and lands on the grants list', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');

	await page.getByTestId('invite-email').fill(`single-${randomUUID().slice(0, 8)}@single.example`);
	await page.getByTestId('invite-tier-request').check();
	await page.getByTestId('invite-send').click();

	await expect(page).toHaveURL(/\/en\/admin\/grants$/);
});

test('an address that already holds access is skipped, and says so', async ({ page }) => {
	const stamp = randomUUID().slice(0, 8);
	const held = `held-${stamp}@held-${stamp}.example`;
	const fresh = `fresh-${stamp}@held-${stamp}.example`;

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');
	await page.getByTestId('invite-email').fill(held);
	await page.getByTestId('invite-tier-request').check();
	await page.getByTestId('invite-send').click();
	await expect(page).toHaveURL(/\/en\/admin\/grants$/);

	await gotoAdmin(page, '/en/admin/grants/new');
	await page.getByTestId('invite-email').fill(`${held}\n${fresh}`);
	await page.getByTestId('invite-tier-request').check();
	await page.getByTestId('invite-send').click();

	await expect(page.getByTestId('invite-skipped-holds_grant')).toHaveText(
		'Not invited again: already holds access, or access that is waiting for an agreement.'
	);
	await expect(page.locator('[data-testid="invite-result"][data-status="invited"]')).toHaveText(
		new RegExp(fresh)
	);

	const [person] = await db
		.select({ id: requester.id })
		.from(requester)
		.where(inArray(requester.email, [held]));
	expect(
		await db
			.select({ id: accessGrant.id })
			.from(accessGrant)
			.where(inArray(accessGrant.requesterId, [person!.id]))
	).toHaveLength(1);
});

test('the same form posted twice without JavaScript sends once', async ({ page }) => {
	const stamp = randomUUID().slice(0, 8);
	const addresses = [
		`twice-a-${stamp}@twice-${stamp}.example`,
		`twice-b-${stamp}@twice-${stamp}.example`
	];

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');
	const token = await page.locator('input[name="token"]').inputValue();

	// Two native posts of one rendering of the form, as a double click without
	// JavaScript sends them: same fields, same token, the session's cookie.
	// A browser's form post asks for HTML; with the request API's `*/*` the
	// framework answers an action with its JSON envelope instead of the page.
	const post = () =>
		page.request.post('/en/admin/grants/new', {
			form: { email: addresses.join('\n'), tiers: 'request', termDays: '30', token },
			headers: { origin: new URL(page.url()).origin, accept: 'text/html' },
			maxRedirects: 0
		});

	const first = await post();
	expect(first.status()).toBe(200);
	expect(await first.text()).toContain('data-testid="invite-results"');

	const second = await post();
	expect(second.status()).toBe(409);
	expect(await second.text()).toContain('data-testid="invite-already-sent"');

	const people = await db
		.select({ id: requester.id })
		.from(requester)
		.where(inArray(requester.email, addresses));
	expect(
		await db
			.select({ id: accessGrant.id })
			.from(accessGrant)
			.where(
				inArray(
					accessGrant.requesterId,
					people.map((row) => row.id)
				)
			)
	).toHaveLength(2);
});
