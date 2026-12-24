import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { eq, inArray } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, accessRule, requester } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, signInAsApprover, signInAsContributor } from '../helpers/admin';
import { createRule } from '../../src/lib/server/access/rules';
import type { Page } from '@playwright/test';
import { BY, seedDocument } from '../setup/fixtures';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
/** A whole tier would take in documents other files put behind an agreement of theirs. */
let documentId: string;
let documentChoice: string;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	const slug = `invite-${randomUUID().slice(0, 8)}`;
	documentId = await seedDocument(db, { slug, tier: 'request' });
	documentChoice = `invite-document-${slug}`;
});

test.afterAll(async () => {
	await closeDb();
});

/** `fill` sends no key per character, as a phone's keyboard does. */
async function addAddresses(page: Page, addresses: readonly string[]) {
	await page.getByTestId('invite-email').fill(`${addresses.join(', ')}, `);
}

async function paste(page: Page, text: string) {
	await page.getByTestId('invite-email').evaluate((input, pasted) => {
		const data = new DataTransfer();
		data.setData('text/plain', pasted);
		const untouched = input.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
		// A made-up event inserts nothing by itself.
		if (untouched) document.execCommand('insertText', false, pasted);
	}, text);
}

const chip = (page: Page, address: string) =>
	page.locator(`[data-testid="invite-email-chip"][data-address="${address}"]`);

test('several addresses are invited one by one, and the page says what happened to each', async ({
	page
}) => {
	const stamp = randomUUID().slice(0, 8);
	const first = `bulk-a-${stamp}@first-${stamp}.example`;
	const second = `bulk-b-${stamp}@second-${stamp}.example`;

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');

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
	await expect(page.getByTestId('invite-preview')).toHaveText(
		`Recipients by domain: first-${stamp}.example (1), second-${stamp}.example (1)`
	);

	await page.getByTestId(documentChoice).check();
	await page.getByTestId('invite-send').click();
	await expect(page.getByTestId('invite-results')).toHaveCount(0);
	await expect(field).toBeFocused();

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
	await expect(page.getByTestId('invite-email-chip')).toHaveCount(0);

	const named = await db
		.select({ email: requester.email, name: requester.name })
		.from(requester)
		.where(inArray(requester.email, [first, second]));
	expect(Object.fromEntries(named.map((row) => [row.email, row.name]))).toEqual({
		[first]: 'Fiona First',
		[second]: ''
	});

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

test('Enter in the details closes them and sends nothing', async ({ page }) => {
	const stamp = randomUUID().slice(0, 8);
	const first = `enter-a-${stamp}@enter-${stamp}.example`;
	const second = `enter-b-${stamp}@enter-${stamp}.example`;
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');
	const posts: string[] = [];
	page.on('request', (request) => {
		if (request.method() === 'POST' && request.url().endsWith('/admin/grants/new')) {
			posts.push(request.url());
		}
	});

	await page.getByTestId(documentChoice).check();
	await addAddresses(page, [first, second]);
	for (const [field, value] of [
		['invite-name', 'Fiona First'],
		['invite-company', 'First AG']
	] as const) {
		await page.locator(`[data-chip="${first}"]`).click();
		await page.getByTestId(field).fill(value);
		await page.getByTestId(field).press('Enter');
		await expect(page.getByTestId('invite-email-details')).toHaveCount(0);
		await expect(page.locator(`[data-chip="${first}"]`)).toBeFocused();
	}
	await expect(chip(page, first)).toContainText('Fiona First');
	expect(posts).toEqual([]);

	await page.getByTestId('invite-send').click();
	await expect(page.getByTestId('invite-results')).toContainText('2 invited, 0 not invited');
	expect(posts).toHaveLength(1);
	const [row] = await db
		.select({ name: requester.name, company: requester.company })
		.from(requester)
		.where(eq(requester.email, first));
	expect(row).toEqual({ name: 'Fiona First', company: 'First AG' });
});

/** Press and release apart, at one place: Playwright's own click would try again elsewhere. */
async function pressAndRelease(page: Page, testId: string) {
	await page.getByTestId(testId).scrollIntoViewIfNeeded();
	const box = (await page.getByTestId(testId).boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.waitForTimeout(100);
	await page.mouse.up();
}

test('the first click after typing the last address counts', async ({ page }) => {
	const stamp = randomUUID().slice(0, 8);
	const at = `@click-${stamp}.example`;
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');
	const field = page.getByTestId('invite-email');

	await field.fill(`click-a-${stamp}${at}, `);
	await field.pressSequentially(`click-b-${stamp}${at}`);
	await pressAndRelease(page, documentChoice);
	await expect(page.getByTestId('invite-email-chip')).toHaveCount(2);
	await expect(page.getByTestId(documentChoice)).toBeChecked();

	await field.pressSequentially('not-an-address');
	await pressAndRelease(page, 'invite-send');
	await expect(page.getByTestId('invite-email-problem')).toBeVisible();
	await expect(field).toBeFocused();
	await expect(page.getByTestId('invite-results')).toHaveCount(0);

	await field.fill(`click-c-${stamp}${at}`);
	await pressAndRelease(page, 'invite-send');
	await expect(page.getByTestId('invite-results')).toContainText('3 invited, 0 not invited');
});

test('a paste, a correction and a suggestion each keep the rest of the field', async ({ page }) => {
	const stamp = randomUUID().slice(0, 8);
	const known = `jan-${stamp}@known-${stamp}.example`;
	await db.insert(requester).values({
		email: known,
		name: `Jan ${stamp}`,
		company: 'Known',
		companyDomain: `known-${stamp}.example`,
		locale: 'en'
	});
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');
	const field = page.getByTestId('invite-email');

	await field.pressSequentially('erika@');
	await paste(page, 'acme.example');
	await expect(field).toHaveValue('erika@acme.example');
	await field.press('Enter');
	await expect(chip(page, 'erika@acme.example')).toBeVisible();

	await field.fill('jane@acme');
	await field.press('Enter');
	await expect(page.getByTestId('invite-email-problem')).toBeVisible();
	await field.selectText();
	await paste(page, 'jane@acme.example');
	await expect(chip(page, 'jane@acme.example')).toBeVisible();
	await expect(field).toHaveValue('');

	await field.pressSequentially('mara@acme ');
	await field.press('ArrowLeft');
	await field.pressSequentially('.com');
	await field.press('Tab');
	await expect(chip(page, 'mara@acme.com')).toBeVisible();
	await expect(page.getByTestId('invite-email-chip')).toHaveCount(3);

	await field.fill(`erika@acme, jan ${stamp}`);
	await page.getByRole('option', { name: new RegExp(known) }).click();
	await expect(chip(page, known)).toBeVisible();
	await expect(field).toHaveValue('erika@acme');
	await expect(page.getByTestId('invite-email-problem')).toHaveText(
		'erika@acme is not a valid email address.'
	);
});

test('the send button says it is busy while an invitation is being sent', async ({ page }) => {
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
	await page.getByTestId(documentChoice).check();
	const send = page.getByTestId('invite-send');
	await send.click();
	// Busy, not disabled: `disabled` would mute the button's fill on every send.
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

	const lookups: string[] = [];
	page.on('request', (request) => {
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

	await page.getByTestId(documentChoice).check();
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
		{
			email: `solo-${stamp}@unruled-${stamp}.example`,
			name: 'Solo',
			company: 'Solo Ltd',
			companyDomain: `unruled-${stamp}.example`,
			locale: 'en'
		}
	]);
	const ruleId = await createRule(
		db,
		{
			pattern: domain,
			action: 'auto_approve',
			tiers: [],
			priority: 10,
			requiredLabelId: null,
			note: null
		},
		BY
	);

	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/en/admin/grants/new');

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

		await field.pressSequentially(colleague);
		await field.press('Enter');
		await page.locator(`[data-chip="${colleague}"]`).focus();
		await page.keyboard.press('Enter');
		await expect(page.getByTestId('invite-company')).toHaveValue(`Known ${stamp} GmbH`);
		await expect(page.getByTestId('invite-name')).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(page.locator(`[data-chip="${colleague}"]`)).toBeFocused();

		await field.pressSequentially(stranger);
		await field.press('Enter');
		await page.locator(`[data-chip="${stranger}"]`).click();
		await expect(page.getByTestId('invite-company')).toHaveValue('');
		await page.getByTestId('invite-email-details-done').click();

		await field.focus();
		await field.press('Backspace');
		await expect(chip(page, stranger)).toBeVisible();
		await field.press('Backspace');
		await expect(chip(page, stranger)).toHaveCount(0);
		await expect(chip(page, colleague)).toBeVisible();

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

	// A context per role: the dev IdP remembers who signed in last.
	async function as(signIn: (page: Page) => Promise<void>, ask: (page: Page) => Promise<void>) {
		const context = await browser.newContext();
		const staffPage = await context.newPage();
		await signIn(staffPage);
		await ask(staffPage);
		await context.close();
	}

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
		const search = await lookup({ q: `lookup-${stamp}` }, approver);
		expect(search.status()).toBe(403);
		expect(await search.text()).not.toContain(email);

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
	await page.getByTestId(documentChoice).check();
	await page.getByTestId('invite-send').click();

	await expect(page).toHaveURL(/\/en\/admin\/grants$/);
});

test('Enter that ends an input-method composition commits nothing', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');
	const field = page.getByTestId('invite-email');

	await field.fill('たなか');
	await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
	await field.press('ArrowRight');
	await expect(page.getByTestId('invite-email-problem')).toHaveCount(0);

	await field.press('Enter');
	await expect(page.getByRole('alert')).toHaveText('たなか is not a valid email address.');
});

test('the confirmation of a deny rule is asked of one address, not of a list', async ({ page }) => {
	const domain = `denied-${randomUUID().slice(0, 8)}.example`;
	const ruleId = await createRule(
		db,
		{
			pattern: domain,
			action: 'deny',
			tiers: [],
			priority: 1,
			requiredLabelId: null,
			note: null
		},
		BY
	);
	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/en/admin/grants/new');
		await addAddresses(page, [`one@${domain}`]);
		await page.getByTestId(documentChoice).check();
		await page.getByTestId('invite-send').click();
		await expect(page.getByTestId('invite-deny-confirm')).toBeVisible();

		await addAddresses(page, [`two@other-${domain}`]);
		await expect(page.getByTestId('invite-deny-confirm')).toHaveCount(0);
		await page.getByTestId('invite-send').click();
		await expect(page.getByTestId('invite-results')).toContainText('1 invited, 1 not invited');
	} finally {
		await db.delete(accessRule).where(eq(accessRule.id, ruleId));
	}
});

test('an address that already holds access is skipped, and says so', async ({ page }) => {
	const stamp = randomUUID().slice(0, 8);
	const held = `held-${stamp}@held-${stamp}.example`;
	const fresh = `fresh-${stamp}@held-${stamp}.example`;

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants/new');
	await addAddresses(page, [held]);
	await page.getByTestId(documentChoice).check();
	await page.getByTestId('invite-send').click();
	await expect(page).toHaveURL(/\/en\/admin\/grants$/);

	await gotoAdmin(page, '/en/admin/grants/new');
	await addAddresses(page, [held, fresh]);
	await page.getByTestId(documentChoice).check();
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

	// As a double click without scripts sends them; for `*/*` SvelteKit would answer in JSON.
	const post = () =>
		page.request.post('/en/admin/grants/new', {
			form: { addresses: addresses.join(', '), documentIds: documentId, termDays: '30', token },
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
		await page.getByTestId(documentChoice).check();
		await page.getByTestId('invite-send').click();

		await expect(page.getByTestId('invite-results')).toContainText('2 invited, 0 not invited');
		expect(
			await db
				.select({ id: requester.id })
				.from(requester)
				.where(inArray(requester.email, addresses))
		).toHaveLength(2);
	});

	test('a refused invitation keeps the scope, term and language that were chosen', async ({
		page
	}) => {
		const domain = `denied-${randomUUID().slice(0, 8)}.example`;
		const ruleId = await createRule(
			db,
			{
				pattern: domain,
				action: 'deny',
				tiers: [],
				priority: 1,
				requiredLabelId: null,
				note: null
			},
			BY
		);
		try {
			await signInAsAdmin(page);
			await page.goto('/en/admin/grants/new');
			await page.getByLabel('Email addresses').fill(`one@${domain}`);
			await page.getByTestId(documentChoice).check();
			await page.getByTestId('invite-term-days').fill('7');
			await page.getByTestId('invite-locale').selectOption('en');
			await page.getByTestId('invite-send').click();

			await expect(page.getByTestId('invite-deny-confirm')).toBeVisible();
			await expect(page.getByTestId(documentChoice)).toBeChecked();
			await expect(page.getByTestId('invite-term-days')).toHaveValue('7');
			await expect(page.getByTestId('invite-locale')).toHaveValue('en');
		} finally {
			await db.delete(accessRule).where(eq(accessRule.id, ruleId));
		}
	});
});
