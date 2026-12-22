import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, ndaTemplateVersion } from '../../src/lib/server/db/schema';
import { seedAgreement, seedInertGrant, seedRequester } from '../setup/fixtures';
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

/** A body in both locales: a version missing one is not renderable. */
async function inertGrant(): Promise<{ grantId: string; templateId: string; email: string }> {
	const stamp = randomUUID().slice(0, 8);
	const { templateId } = await seedAgreement(db, {
		slug: `grants-e2e-${stamp}`,
		locales: ['de', 'en']
	});
	const email = `grants-e2e-${stamp}@grants-e2e.example`;
	const requesterId = await seedRequester(db, { email });
	const grantId = await seedInertGrant(db, { requesterId, requires: [templateId] });

	return { grantId, templateId, email };
}

test('a grant has a detail view, and it holds what the narrow table sheds', async ({ page }) => {
	const { grantId, email } = await inertGrant();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/grants/${grantId}`);

	await expect(page.getByTestId('grant-detail-granted')).not.toBeEmpty();
	await expect(page.getByTestId('grant-detail-company')).not.toBeEmpty();
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Zustimmung ausstehend');
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText(email);

	await expect(page.getByTestId('grant-detail-requirements')).toContainText('Erforderlich');
});

test('a grant id that is not a uuid is a 404, not a 500', async ({ page }) => {
	await signInAsAdmin(page);

	const response = await page.goto('/de/admin/grants/not-a-uuid');

	expect(response?.status()).toBe(404);
});

test('a blocked grant says so in its badge and in a row of its own', async ({ page }) => {
	const { grantId, templateId } = await inertGrant();
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Blockiert');
	await expect(page.getByTestId(`grant-${grantId}-problem`)).toBeVisible();
	await expect(page.getByTestId(`grant-blocked-${grantId}`)).toBeVisible();

	await expect(page.getByTestId(`grant-${grantId}`)).toBeVisible();

	await page.getByTestId('grant-segment-ended').click();
	await expect(page).toHaveURL(/\?segment=ended$/);
	await page.reload();
	await expect(page.getByTestId('grant-segment-ended')).toHaveAttribute('aria-current', 'true');
});

test('a revoked grant stays visible, struck through, with the date it ended', async ({ page }) => {
	const { grantId } = await inertGrant();
	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, grantId));

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	const row = page.getByTestId(`grant-${grantId}`);
	await expect(row).toBeVisible();
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Widerrufen');
	await expect(page.getByTestId(`grant-revoked-${grantId}`)).toContainText('Widerrufen am');
	await expect(row).toHaveClass(/line-through/);
});

test('the grants list links each row to its detail view', async ({ page }) => {
	const { grantId, email } = await inertGrant();

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	await page
		.getByTestId(`grant-${grantId}`)
		.getByRole('link', { name: email, exact: true })
		.click();
	await expect(page).toHaveURL(new RegExp(`/de/admin/grants/${grantId}$`));
});

test('an invitation to an address longer than a mail server accepts is refused', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants/new');

	await page.getByTestId('invite-email').fill(`long@${'a.'.repeat(300)}example`);
	await page.getByTestId('invite-send').click();

	await expect(page.getByTestId('invite-error')).toBeVisible();
});
