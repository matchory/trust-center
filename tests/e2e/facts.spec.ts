import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from './fixtures';
import { eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRequest, outboundEmail } from '../../src/lib/server/db/schema';
import { publishRequestableDocument } from '../helpers/access';
import { createApiClientViaAdmin, gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { awaitHydration } from '../helpers/hydration';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
let unpublish: (() => Promise<void>) | undefined;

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

async function createLabelViaAdmin(page: Page, key: string): Promise<void> {
	await gotoAdmin(page, '/de/admin/labels?new');
	await page.getByTestId('label-name').fill(key);
	await page.getByTestId('label-key').fill(key);
	await submitAndWait(page, 'label-create', '?/create');
	await expect(page.getByTestId('label-key-shown')).toHaveText(key);
}

async function requestAndVerify(page: Page, domain: string): Promise<string | undefined> {
	const email = `e2e-${randomUUID().slice(0, 8)}@${domain}`;

	await page.goto('/de/request');
	await awaitHydration(page);
	await page.getByTestId('request-email').fill(email);
	await page.fill('input[name="name"]', 'E2E Person');
	await page.fill('input[name="company"]', 'Acme');
	await page.getByTestId('request-everything').check();
	await page.getByTestId('request-submit').click();
	await expect(page.getByTestId('request-submitted')).toBeVisible();

	const [submitted] = await db
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.where(eq(accessRequest.submittedEmail, email));
	if (!submitted) throw new Error('the submission produced no request row');

	const [queued] = await db.select().from(outboundEmail).where(eq(outboundEmail.to, email));
	const linkUrl = String((queued?.payload as { url?: string } | null)?.url ?? '');
	const token = new URL(linkUrl).searchParams.get('token');
	if (!token) throw new Error('no verification token was queued');

	await page.goto(`/de/access/verify?token=${encodeURIComponent(token)}`);
	await awaitHydration(page);
	await page.getByTestId('verify-confirm').click();
	await expect(page).toHaveURL(/\/de\/access(\?confirmed=1)?$/);

	const [request] = await db
		.select({ status: accessRequest.status })
		.from(accessRequest)
		.where(eq(accessRequest.id, submitted.id));

	return request?.status;
}

test('a labelled domain auto-approves, and the same domain without the label does not', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);

	const stamp = randomUUID().slice(0, 8);
	// Bare on both sides: a bare domain and a wildcard never match each other.
	const domain = `${stamp}.example`;
	const labelKey = `crm-${stamp}`;

	await createLabelViaAdmin(page, labelKey);

	await gotoAdmin(page, '/de/admin/rules/new');
	await page.getByTestId('rule-pattern').fill(domain);
	await page.getByTestId('rule-action').selectOption('auto_approve');
	// Checked, it would confer the tier, and another spec's NDA document would send that to review.
	await page.getByTestId('rule-tier-request').uncheck();
	await page.getByTestId('rule-required-label').selectOption({ label: labelKey });
	await submitAndWait(page, 'rule-create', '/admin/rules/new');

	const { token } = await createApiClientViaAdmin(page, ['facts:write'], { labelKeys: [labelKey] });

	const asserted = await request.put('/api/v2/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: domain, labels: [labelKey] }
	});
	expect(asserted.status()).toBe(200);
	expect(await asserted.json()).toMatchObject({ pattern: domain, labels: [labelKey] });

	expect(await requestAndVerify(page, domain)).toBe('approved');

	const retracted = await request.put('/api/v2/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: domain, labels: [] }
	});
	expect(await retracted.json()).toMatchObject({ labels: [] });

	expect(await requestAndVerify(page, domain)).toBe('pending');
});

test('refuses a label the token may not assert', async ({ page, request }) => {
	await signInAsAdmin(page);

	const stamp = randomUUID().slice(0, 8);
	const ownKey = `own-${stamp}`;
	const otherKey = `other-${stamp}`;

	await createLabelViaAdmin(page, ownKey);
	await createLabelViaAdmin(page, otherKey);

	const { token } = await createApiClientViaAdmin(page, ['facts:write'], { labelKeys: [ownKey] });

	const response = await request.put('/api/v2/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: `${stamp}.example`, labels: [otherKey] }
	});

	expect(response.status()).toBe(422);
	expect((await response.json()).detail).toContain(otherKey);

	const read = await request.get(`/api/v2/facts?pattern=${stamp}.example`, {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(await read.json()).toMatchObject({ labels: [] });
});

test('refuses a pattern longer than a DNS name', async ({ page, request }) => {
	await signInAsAdmin(page);

	const stamp = randomUUID().slice(0, 8);
	const key = `len-${stamp}`;
	await createLabelViaAdmin(page, key);
	const { token } = await createApiClientViaAdmin(page, ['facts:write'], { labelKeys: [key] });

	const response = await request.put('/api/v2/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: `${'a'.repeat(260)}.example`, labels: [key] }
	});

	expect(response.status()).toBe(422);
});

test('refuses a wildcard over a public suffix, but lets it be cleared', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);
	const key = `suffix-${randomUUID().slice(0, 8)}`;
	await createLabelViaAdmin(page, key);
	const { token } = await createApiClientViaAdmin(page, ['facts:write'], { labelKeys: [key] });
	const put = (labels: string[]) =>
		request.put('/api/v2/facts', {
			headers: { authorization: `Bearer ${token}` },
			data: { pattern: '*.co.uk', labels }
		});

	const refused = await put([key]);
	expect(refused.status()).toBe(422);
	expect((await refused.json()).detail).toBe('pattern covers a public suffix: co.uk');

	expect((await put([])).status()).toBe(200);
});

test('refuses a facts call from an activity:read token', async ({ page, request }) => {
	await signInAsAdmin(page);
	const { token } = await createApiClientViaAdmin(page, ['activity:read']);

	const response = await request.put('/api/v2/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: 'acme.example', labels: [] }
	});
	expect(response.status()).toBe(403);
});

test('deleting a fact says which rules it stops meeting, then removes it', async ({
	page,
	request
}) => {
	await signInAsAdmin(page);

	const stamp = randomUUID().slice(0, 8);
	const key = `gone-${stamp}`;
	const pattern = `${stamp}.example`;
	await createLabelViaAdmin(page, key);
	const { token } = await createApiClientViaAdmin(page, ['facts:write'], { labelKeys: [key] });
	const asserted = await request.put('/api/v2/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern, labels: [key] }
	});
	expect(asserted.status()).toBe(200);
	// A second row, for focus to go to once the first is gone.
	const other = await request.put('/api/v2/facts', {
		headers: { authorization: `Bearer ${token}` },
		data: { pattern: `other-${pattern}`, labels: [key] }
	});
	expect(other.status()).toBe(200);

	await gotoAdmin(page, '/de/admin/facts');
	const row = page.locator('[data-testid^="fact-row-"]').filter({
		has: page.getByText(pattern, { exact: true })
	});
	await expect(row).toHaveCount(1);
	const deleteId = (await row
		.locator('summary[data-testid^="fact-delete-"]')
		.getAttribute('data-testid'))!;

	await page.getByTestId(deleteId).click();
	await expect(row).toContainText(
		`Adressen unter ${pattern} erfüllen Zugangsregeln, die das Merkmal ${key} verlangen, danach nicht mehr`
	);
	await submitAndWait(page, `${deleteId}-confirm`, '?/delete');
	await expect(row).toHaveCount(0);
	await expect(page.locator('summary[data-testid^="fact-delete-"]:focus')).toHaveCount(1);
	await expect(page.getByTestId('admin-announcement')).toHaveText('„Löschen“ wurde ausgeführt.');

	const read = await request.get(`/api/v2/facts?pattern=${pattern}`, {
		headers: { authorization: `Bearer ${token}` }
	});
	expect(await read.json()).toMatchObject({ labels: [] });
});
