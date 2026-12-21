import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { eq, inArray } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, accessRule, requester } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, signInAsApprover, signInAsContributor } from '../helpers/admin';
import { createRule } from '../../src/lib/server/access/rules';
import type { Page } from '@playwright/test';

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
 * Types the addresses into the address field, each ended by a comma, so each
 * becomes a chip. `fill` inserts text without a key per character, which is
 * what a phone's keyboard does too: the field reads the commas from what
 * arrived rather than from keys.
 */
async function addAddresses(page: Page, addresses: readonly string[]) {
	await page.getByTestId('invite-email').fill(`${addresses.join(', ')}, `);
}

/** A paste into the address field, as the clipboard hands it over. */
async function paste(page: Page, text: string) {
	await page.getByTestId('invite-email').evaluate((input, pasted) => {
		const data = new DataTransfer();
		data.setData('text/plain', pasted);
		input.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
	}, text);
}

const chip = (page: Page, address: string) =>
	page.locator(`[data-testid="invite-email-chip"][data-address="${address}"]`);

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

	// One typed and ended with Enter, one pasted beside something that is not
	// an address: that stays as text, with the reason, and holds the send back.
	const field = page.getByTestId('invite-email');
	await field.pressSequentially(first);
	await field.press('Enter');
	await paste(page, `${second}, not-an-address`);
	await expect(chip(page, first)).toBeVisible();
	await expect(chip(page, second)).toBeVisible();
	await expect(field).toHaveValue('not-an-address');
	await expect(page.getByTestId('invite-email-problem')).toHaveText(
		'not-an-address is not a valid email address.'
	);
	// Before anything is sent: which companies this paste reaches.
	await expect(page.getByTestId('invite-preview')).toHaveText(
		`Recipients by domain: first-${stamp}.example (1), second-${stamp}.example (1)`
	);

	await page.getByTestId('invite-tier-request').check();
	await page.getByTestId('invite-send').click();
	await expect(page.getByTestId('invite-results')).toHaveCount(0);
	await expect(field).toBeFocused();

	// A name for the first, typed in the chip's own editor.
	await field.fill('');
	await page.locator(`[data-chip="${first}"]`).click();
	await page.getByTestId('invite-name').fill('Fiona First');
	await page.getByTestId('invite-email-details-done').click();
	await expect(chip(page, first)).toContainText('Fiona First');

	await page.getByTestId('invite-send').click();

	const results = page.getByTestId('invite-results');
	await expect(results).toBeVisible();
	await expect(results).toContainText('2 invited, 0 not invited');
	await expect(page.getByTestId('invite-results-domains')).toHaveText(
		`Invited by domain: first-${stamp}.example (1), second-${stamp}.example (1)`
	);
	await expect(page.locator('[data-testid="invite-result"][data-status="invited"]')).toHaveCount(2);
	// The send emptied the field for the next invitation.
	await expect(page.getByTestId('invite-email-chip')).toHaveCount(0);

	// Each with their own name: the one typed for the first, none for the second.
	const named = await db
		.select({ email: requester.email, name: requester.name })
		.from(requester)
		.where(inArray(requester.email, [first, second]));
	expect(Object.fromEntries(named.map((row) => [row.email, row.name]))).toEqual({
		[first]: 'Fiona First',
		[second]: ''
	});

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

	await addAddresses(page, addresses);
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

test('more addresses than one form may send stay out of the list, and nothing is sent', async ({
	page
}) => {
	const stamp = randomUUID().slice(0, 8);
	const many = Array.from({ length: 51 }, (_, index) => `many-${index}@many-${stamp}.example`);

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');

	// The whole paste is looked up in one question, not fifty.
	const lookups: string[] = [];
	page.on('request', (request) => {
		// Address lookups only: the entry left in the field is searched for too.
		const body = request.postData() ?? '';
		if (request.url().endsWith('/admin/grants/new/invitees') && body.includes('"emails"')) {
			lookups.push(body);
		}
	});
	await paste(page, many.join('\n'));
	await expect(page.getByTestId('invite-email-chip')).toHaveCount(50);
	await expect.poll(() => lookups.length).toBe(1);
	expect(JSON.parse(lookups[0]!).emails).toHaveLength(50);
	await expect(page.getByTestId('invite-email')).toHaveValue(many[50]!);
	await expect(page.getByTestId('invite-email-problem')).toHaveText(
		'At most 50 addresses at a time.'
	);

	// The fifty-first is still in the field, so the form is not sent.
	await page.getByTestId('invite-tier-request').check();
	await page.getByTestId('invite-send').click();
	await expect(page.getByTestId('invite-email')).toBeFocused();
	expect(
		await db.select({ id: requester.id }).from(requester).where(inArray(requester.email, many))
	).toHaveLength(0);
});

test('a known person is found by name and picked by keyboard, and a ruled domain fills in the company', async ({
	page
}) => {
	const stamp = randomUUID().slice(0, 8);
	const domain = `known-${stamp}.example`;
	const known = `kim-${stamp}@${domain}`;
	const colleague = `lou-${stamp}@${domain}`;
	const stranger = `sam-${stamp}@unruled-${stamp}.example`;
	await db.insert(requester).values([
		{
			email: known,
			name: `Kim ${stamp} Known`,
			company: `Known ${stamp} GmbH`,
			companyDomain: domain,
			locale: 'en'
		},
		// Alone on a domain no rule names, as on a free-mail domain.
		{
			email: `solo-${stamp}@unruled-${stamp}.example`,
			name: 'Solo',
			company: 'Solo Ltd',
			companyDomain: `unruled-${stamp}.example`,
			locale: 'en'
		}
	]);
	// The operator has said this domain is a company they deal with.
	const ruleId = await createRule(db, {
		pattern: domain,
		action: 'auto_approve',
		tiers: [],
		priority: 10,
		requiredLabelId: null,
		note: null
	});

	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/en/admin/grants/new');

		// A name with a space is a search, not two refused addresses.
		const field = page.getByTestId('invite-email');
		await field.pressSequentially(`Kim ${stamp}`);
		await expect(page.getByTestId('invite-email-problem')).toHaveCount(0);
		await expect(field).toHaveValue(`Kim ${stamp}`);
		await expect(field).toHaveAttribute('aria-expanded', 'true');
		const option = page.getByRole('option', { name: new RegExp(known) });
		await expect(option).toBeVisible();
		await field.press('ArrowDown');
		await expect(option).toHaveAttribute('aria-selected', 'true');
		await expect(field).toHaveAttribute(
			'aria-activedescendant',
			(await option.getAttribute('id'))!
		);
		await field.press('Enter');

		await expect(chip(page, known)).toContainText(`Kim ${stamp} Known`);
		await expect(field).toHaveValue('');
		await expect(field).toBeFocused();

		// A new address at the ruled domain: the company is the one known there.
		await field.pressSequentially(colleague);
		await field.press('Enter');
		await page.locator(`[data-chip="${colleague}"]`).focus();
		await page.keyboard.press('Enter');
		await expect(page.getByTestId('invite-company')).toHaveValue(`Known ${stamp} GmbH`);
		await expect(page.getByTestId('invite-name')).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(page.locator(`[data-chip="${colleague}"]`)).toBeFocused();

		// One on a domain no rule names gets no company, whoever is known there.
		await field.pressSequentially(stranger);
		await field.press('Enter');
		await page.locator(`[data-chip="${stranger}"]`).click();
		await expect(page.getByTestId('invite-company')).toHaveValue('');
		await page.getByTestId('invite-email-details-done').click();

		// Backspace in the empty field marks the last chip, and a second removes it.
		await field.focus();
		await field.press('Backspace');
		await expect(chip(page, stranger)).toBeVisible();
		await field.press('Backspace');
		await expect(chip(page, stranger)).toHaveCount(0);
		await expect(chip(page, colleague)).toBeVisible();

		// Tab takes the highlighted suggestion and moves on.
		await chip(page, known).locator('[data-remove]').click();
		await field.pressSequentially(`kim-${stamp}`);
		await expect(option).toBeVisible();
		await field.press('ArrowDown');
		await field.press('Tab');
		await expect(chip(page, known)).toBeVisible();
		await expect(field).not.toBeFocused();
	} finally {
		await db.delete(accessRule).where(eq(accessRule.id, ruleId));
	}
});

test('the lookup behind the address field: admins search, approvers look up exact addresses only', async ({
	page,
	browser
}) => {
	const stamp = randomUUID().slice(0, 8);
	const email = `lookup-${stamp}@lookup-${stamp}.example`;
	await db.insert(requester).values({
		email,
		name: `Lookup ${stamp}`,
		company: 'Lookup AG',
		companyDomain: `lookup-${stamp}.example`,
		locale: 'en'
	});
	const lookup = (question: object, from: Page) =>
		from.request.post('/en/admin/grants/new/invitees', { data: question, maxRedirects: 0 });

	// Each role in a session of its own: the dev IdP remembers who signed in
	// last, so one browser would come back as the same person.
	async function as(signIn: (page: Page) => Promise<void>, ask: (page: Page) => Promise<void>) {
		const context = await browser.newContext();
		const staffPage = await context.newPage();
		await signIn(staffPage);
		await ask(staffPage);
		await context.close();
	}

	// Nobody signed in: refused before the endpoint runs.
	await page.goto('/en');
	expect((await lookup({ q: `lookup-${stamp}` }, page)).ok()).toBe(false);

	await as(signInAsAdmin, async (admin) => {
		const found = await lookup({ q: `lookup-${stamp}` }, admin);
		expect(found.status()).toBe(200);
		expect(await found.json()).toEqual({
			people: [{ email, name: `Lookup ${stamp}`, company: 'Lookup AG' }]
		});
	});

	await as(signInAsApprover, async (approver) => {
		// Browsing requesters by a fragment is the admin-only requester list.
		const search = await lookup({ q: `lookup-${stamp}` }, approver);
		expect(search.status()).toBe(403);
		expect(await search.text()).not.toContain(email);

		// The address they already have: whether it is known, and what is kept.
		const exact = await lookup({ emails: [email.toUpperCase()] }, approver);
		expect(exact.status()).toBe(200);
		expect(await exact.json()).toEqual({
			people: [
				{
					email,
					known: { email, name: `Lookup ${stamp}`, company: 'Lookup AG' },
					company: 'Lookup AG'
				}
			]
		});
		// Something that is not an address is no lookup at all.
		expect((await lookup({ emails: [`lookup-${stamp}`] }, approver)).status()).toBe(400);
	});

	await as(signInAsContributor, async (contributor) => {
		const refused = await lookup({ emails: [email] }, contributor);
		expect(refused.status()).toBeGreaterThanOrEqual(300);
		expect(await refused.text()).not.toContain(email);
	});
});

test('one address is still the single invitation, and lands on the grants list', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');

	await addAddresses(page, [`single-${randomUUID().slice(0, 8)}@single.example`]);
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
	await addAddresses(page, [held]);
	await page.getByTestId('invite-tier-request').check();
	await page.getByTestId('invite-send').click();
	await expect(page).toHaveURL(/\/en\/admin\/grants$/);

	await gotoAdmin(page, '/en/admin/grants/new');
	await addAddresses(page, [held, fresh]);
	await page.getByTestId('invite-tier-request').check();
	await page.getByTestId('invite-send').click();

	await expect(page.getByTestId('invite-skipped-holds_grant')).toHaveText(
		'Not invited: already has access, or access waiting for their agreement.'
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
			form: { addresses: addresses.join(', '), tiers: 'request', termDays: '30', token },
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

test.describe('without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	test('the plain field invites comma-separated addresses', async ({ page }) => {
		const stamp = randomUUID().slice(0, 8);
		const addresses = [
			`plain-a-${stamp}@plain-${stamp}.example`,
			`plain-b-${stamp}@plain-${stamp}.example`
		];

		await signInAsAdmin(page);
		await page.goto('/en/admin/grants/new');

		await page.getByLabel('Email addresses').fill(addresses.join(', '));
		await page.getByTestId('invite-tier-request').check();
		await page.getByTestId('invite-send').click();

		await expect(page.getByTestId('invite-results')).toContainText('2 invited, 0 not invited');
		expect(
			await db
				.select({ id: requester.id })
				.from(requester)
				.where(inArray(requester.email, addresses))
		).toHaveLength(2);
	});
});
