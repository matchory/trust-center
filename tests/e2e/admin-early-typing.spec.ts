import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createRule } from '../../src/lib/server/access/rules';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessRequest,
	accessRequestDocument,
	accessRule,
	document,
	documentCategory,
	requester
} from '../../src/lib/server/db/schema';
import { signInAsAdmin } from '../helpers/admin';
import { gotoBeforeScripts } from '../helpers/hydration';
import { BY, seedDocument, seedRequest, seedRequester } from '../setup/fixtures';
import { expect, test } from './fixtures';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
let ruleId: string;
const pattern = `early-${randomUUID().slice(0, 8)}.example`;

test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	ruleId = await createRule(
		db,
		{
			pattern,
			action: 'auto_approve',
			tiers: ['request'],
			priority: 100,
			requiredLabelId: null,
			note: 'saved'
		},
		BY
	);
});

test.afterAll(async () => {
	await db.delete(accessRule).where(eq(accessRule.id, ruleId));
	await closeDb();
});

test('what is typed before the page has hydrated stays, and is what a save stores', async ({
	page
}) => {
	await signInAsAdmin(page);
	const hydrate = await gotoBeforeScripts(page, `/en/admin/rules/${ruleId}`);

	await page.getByTestId('rule-note').fill('typed early');
	await page.getByTestId('rule-priority').fill('7');
	await page.getByTestId('rule-action').selectOption('deny');
	await hydrate();

	await expect(page.getByTestId('rule-note')).toHaveValue('typed early');
	await expect(page.getByTestId('rule-priority')).toHaveValue('7');
	await expect(page.getByTestId('rule-action')).toHaveValue('deny');

	await page.getByTestId('rule-save').click();
	await expect(page.getByTestId('rule-saved')).toBeVisible();
	await expect(page.getByTestId('rule-note')).toHaveValue('typed early');
	await expect(page.getByTestId('rule-priority')).toHaveValue('7');

	const [stored] = await db.select().from(accessRule).where(eq(accessRule.id, ruleId));
	expect(stored).toMatchObject({ note: 'typed early', priority: 7, action: 'deny' });
});

test('a search typed before a list has hydrated filters it', async ({ page }) => {
	await signInAsAdmin(page);
	const hydrate = await gotoBeforeScripts(page, '/en/admin/rules');

	await expect(page.getByTestId(`rule-${ruleId}`)).toBeVisible();
	await page.getByTestId('rule-search').fill('no-such-pattern');
	await hydrate();

	await expect(page.getByTestId('rule-search')).toHaveValue('no-such-pattern');
	await expect(page.getByTestId('rule-no-matches')).toBeVisible();

	await page.getByTestId('rule-no-matches').getByRole('button').click();
	await expect(page.getByTestId('rule-search')).toHaveValue('');
	await expect(page.getByTestId(`rule-${ruleId}`)).toBeVisible();
});

test('a term typed and a document unticked before the decision page has hydrated both stay', async ({
	page
}) => {
	const slug = `early-${randomUUID().slice(0, 8)}`;
	const documentId = await seedDocument(db, { slug, tier: 'request' });
	const requesterId = await seedRequester(db);
	const requestId = await seedRequest(db, { requesterId });
	await db.insert(accessRequestDocument).values({ requestId, documentId });

	try {
		await signInAsAdmin(page);
		const hydrate = await gotoBeforeScripts(page, `/en/admin/requests/${requestId}`);
		await page.getByTestId('decision-verdict-approve').check();
		await page.getByTestId('decision-term-days').fill('3650');
		await page.getByTestId(`decision-document-${slug}`).uncheck();
		await page.getByTestId('decision-tier-request').check();
		await hydrate();

		await expect(page.getByTestId('decision-verdict-approve')).toBeChecked();
		await expect(page.getByTestId('decision-tier-request')).toBeChecked();
		await expect(page.getByTestId(`decision-document-${slug}`)).not.toBeChecked();

		await expect(page.getByTestId('decision-term-days')).toHaveValue('3650');
		const end = new Date(Date.now() + 3650 * 86_400_000);
		await expect(page.getByTestId('decision-term-hint')).toContainText(String(end.getFullYear()));
	} finally {
		await db.delete(accessRequest).where(eq(accessRequest.id, requestId));
		await db.delete(requester).where(eq(requester.id, requesterId));
		const [row] = await db
			.delete(document)
			.where(eq(document.id, documentId))
			.returning({ categoryId: document.categoryId });
		await db.delete(documentCategory).where(eq(documentCategory.id, row!.categoryId));
	}
});

test('a tier ticked and one unticked before a rule’s page has hydrated both stay', async ({
	page
}) => {
	await signInAsAdmin(page);
	const hydrate = await gotoBeforeScripts(page, `/en/admin/rules/${ruleId}`);
	await page.getByTestId('rule-action').selectOption('auto_approve');
	await page.getByTestId('rule-tier-request').uncheck();
	await page.getByTestId('rule-tier-nda').check();
	await hydrate();

	await expect(page.getByTestId('rule-tier-nda')).toBeChecked();
	await expect(page.getByTestId('rule-tier-request')).not.toBeChecked();
});

test('a scope ticked before the new grant page has hydrated stays', async ({ page }) => {
	await signInAsAdmin(page);
	const hydrate = await gotoBeforeScripts(page, '/en/admin/grants/new');
	await page.getByTestId('invite-tier-request').check();
	await hydrate();

	await expect(page.getByTestId('invite-tier-request')).toBeChecked();
});

test('a file chosen before the page has hydrated is named', async ({ page }) => {
	await signInAsAdmin(page);
	const hydrate = await gotoBeforeScripts(page, '/en/admin/settings/branding');

	const logo = page.locator('input[type=file][name=logo]');
	await logo.setInputFiles({
		name: 'early.svg',
		mimeType: 'image/svg+xml',
		buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
	});
	await hydrate();

	const dropzone = page.locator('label').filter({ has: logo });
	await expect(dropzone.getByTestId('file-chosen')).toHaveText('early.svg');
});

test('an address typed before the invite page has hydrated becomes a chip', async ({ page }) => {
	await signInAsAdmin(page);
	const hydrate = await gotoBeforeScripts(page, '/en/admin/grants/new');

	await page.getByTestId('invite-email').fill('early@typed.example');
	await hydrate();

	await expect(
		page.locator('[data-testid="invite-email-chip"][data-address="early@typed.example"]')
	).toBeVisible();
});
