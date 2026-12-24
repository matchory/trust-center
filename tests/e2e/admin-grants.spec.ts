import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantNda,
	accessGroup,
	ndaTemplateVersion
} from '../../src/lib/server/db/schema';
import {
	BY,
	gateGrantBehind,
	seedAgreement,
	seedGrant,
	seedInertGrant,
	seedRequester
} from '../setup/fixtures';
import { gotoAdmin, openConfirm, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { purgeRequester } from '../../src/lib/server/purge';
import { createLocalStorage } from '../../src/lib/server/storage/local';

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
async function inertGrant(): Promise<{
	grantId: string;
	templateId: string;
	email: string;
	slug: string;
}> {
	const stamp = randomUUID().slice(0, 8);
	const slug = `grants-e2e-${stamp}`;
	const { templateId } = await seedAgreement(db, {
		slug,
		locales: ['de', 'en']
	});
	const email = `grants-e2e-${stamp}@grants-e2e.example`;
	const requesterId = await seedRequester(db, { email });
	const grantId = await seedInertGrant(db, { requesterId, requires: [templateId] });
	await gateGrantBehind(db, { grantId, templateId });

	return { grantId, templateId, email, slug };
}

test('a grant has a detail view, and it holds what the narrow table sheds', async ({ page }) => {
	const { grantId, templateId, email } = await inertGrant();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/grants/${grantId}`);

	await expect(page.getByTestId('grant-detail-granted')).not.toBeEmpty();
	await expect(page.getByTestId('grant-detail-company')).not.toBeEmpty();
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Zustimmung ausstehend');
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Fixture Requester');
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fixture Requester');
	await expect(page.getByText(`Fixture GmbH · ${email}`)).toBeVisible();

	await expect(page.getByTestId('grant-detail-requirements')).toContainText('Erforderlich');
	await expect(page.getByTestId('grant-detail-current')).toContainText('Noch nicht zugestimmt');
	await expect(page.getByTestId('grant-detail-due')).toBeVisible();

	await db
		.update(accessGroup)
		.set({ ndaTemplateId: null })
		.where(eq(accessGroup.ndaTemplateId, templateId));
	await gotoAdmin(page, `/en/admin/grants/${grantId}`);
	await expect(page.getByTestId('grant-detail-current')).toHaveText('No agreement is needed.');
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Ready to start');
	await expect(page.getByTestId('grant-detail-due')).toHaveCount(0);
	await expect(page.getByTestId('grant-detail-requirements')).toContainText('Required');
	await gotoAdmin(page, '/en/admin/grants');
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Ready to start');
});

test('an outstanding agreement is waived on the grant once confirmed, and the grant starts', async ({
	page
}) => {
	const { grantId, email, slug } = await inertGrant();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/en/admin/grants/${grantId}`);
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Waiting for agreement');

	expect(await openConfirm(page, `grant-waive-${slug}`)).toBe(
		`Waive “${slug}” for ${email}? This cannot be taken back.`
	);
	const [before] = await db
		.select()
		.from(accessGrantNda)
		.where(eq(accessGrantNda.grantId, grantId));
	expect(before!.disposition).toBe('required');

	await page.getByTestId(`grant-waive-${slug}-reason`).fill('Group contract');
	await submitAndWait(page, `grant-waive-${slug}-confirm`, '?/waive');

	await expect(page.getByTestId('grant-detail-requirements')).toContainText(
		'Waived: Group contract'
	);
	await expect(page.getByTestId('grant-detail-current')).toHaveText('No agreement is needed.');
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Active');
	const [grant] = await db
		.select({ expiresAt: accessGrant.expiresAt })
		.from(accessGrant)
		.where(eq(accessGrant.id, grantId));
	expect(grant!.expiresAt).toBeInstanceOf(Date);
});

test('grants with no end date sort last by expiry, whichever way', async ({ page }) => {
	const waiting = await inertGrant();
	const requesterId = await seedRequester(db, {
		email: `dated-${randomUUID()}@grants-e2e.example`
	});
	const dated = await seedGrant(db, { requesterId });

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants?segment=all');
	const ids = () =>
		page
			.locator('tr[data-testid^="grant-"]')
			.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid')));

	const header = page.getByRole('columnheader', { name: 'Access ends' });
	for (const direction of ['ascending', 'descending']) {
		while ((await header.getAttribute('aria-sort')) !== direction) {
			await page.getByTestId('grant-sort-expiresAt').click();
		}
		const order = await ids();
		expect(order).toContain(`grant-${dated}`);
		expect(order.indexOf(`grant-${dated}`), direction).toBeLessThan(
			order.indexOf(`grant-${waiting.grantId}`)
		);
	}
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

	try {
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
	} finally {
		// Left gated, the document refuses other specs' invitations to its whole tier.
		await db
			.update(accessGroup)
			.set({ ndaTemplateId: null })
			.where(eq(accessGroup.ndaTemplateId, templateId));
	}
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

	const row = page.getByTestId(`grant-${grantId}`);
	await expect(row).toContainText(email);
	await row.getByRole('link', { name: 'Fixture Requester', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/de/admin/grants/${grantId}$`));
});

test('an invitation to an address longer than a mail server accepts is refused', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants/new');

	// Well formed, so only its length refuses it.
	const long = `long@${'a.'.repeat(300)}example`;
	await page.getByTestId('invite-email').fill(long);
	await page.getByTestId('invite-email').press('Enter');
	await page.getByTestId('invite-send').click();

	await expect(page.getByTestId('invite-email')).toHaveValue(long);
	await expect(page.getByTestId('invite-email-problem')).toBeVisible();
	await expect(page.getByTestId('invite-email-chip')).toHaveCount(0);
});

test('a grant whose term has not begun can be revoked, in the list and on its page', async ({
	page
}) => {
	const inList = await inertGrant();
	const onPage = await inertGrant();
	await signInAsAdmin(page);

	await gotoAdmin(page, '/en/admin/grants');
	await page.getByTestId(`grant-actions-${inList.grantId}`).click();
	await page.getByTestId(`grant-revoke-${inList.grantId}`).click();
	await expect(
		page.getByText(`The access approved for ${inList.email} will not begin.`)
	).toBeVisible();
	await page.getByTestId(`grant-revoke-${inList.grantId}-confirm`).click();
	await expect(page.getByTestId(`grant-revoked-${inList.grantId}`)).toBeVisible();
	await expect(page).toHaveURL(/segment=all/);
	await expect(page.getByTestId(`grant-state-${inList.grantId}`)).toHaveText('Revoked');

	await gotoAdmin(page, `/de/admin/grants/${onPage.grantId}`);
	await page.getByTestId('grant-revoke').click();
	await expect(
		page.getByText(`Der für ${onPage.email} genehmigte Zugang beginnt nicht.`)
	).toBeVisible();
	await page.getByTestId('grant-revoke-confirm').click();
	await expect(page.getByTestId(`grant-state-${onPage.grantId}`)).toHaveText('Widerrufen');
	await expect(page.getByTestId('grant-revoke')).toHaveCount(0);

	for (const { grantId } of [inList, onPage]) {
		const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId));
		expect(row!.revokedAt).not.toBeNull();
	}
});

test('a grant that will still start is not listed as ended', async ({ page }) => {
	const { grantId, templateId } = await inertGrant();
	await db
		.update(accessGroup)
		.set({ ndaTemplateId: null })
		.where(eq(accessGroup.ndaTemplateId, templateId));
	await db
		.update(accessGrant)
		.set({ acceptanceDueAt: new Date(Date.now() - 60_000) })
		.where(eq(accessGrant.id, grantId));

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants');
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Ready to start');
	await gotoAdmin(page, '/en/admin/grants?segment=ended');
	await expect(page.getByTestId('grant-segment-ended')).toHaveAttribute('aria-current', 'true');
	await expect(page.getByTestId(`grant-${grantId}`)).toHaveCount(0);
});

test('an erased holder is named as one, never by the placeholder address', async ({ page }) => {
	const { grantId, slug } = await inertGrant();
	const [grant] = await db
		.select({ requesterId: accessGrant.requesterId })
		.from(accessGrant)
		.where(eq(accessGrant.id, grantId));
	await purgeRequester(db, {
		requesterId: grant!.requesterId,
		staffUserId: BY.staffId,
		ip: null,
		storage: createLocalStorage('./data/storage')
	});

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants?segment=all');
	const row = page.getByTestId(`grant-${grantId}`);
	await expect(row).toContainText('Erased requester');
	await page.getByTestId(`grant-actions-${grantId}`).click();
	await page.getByTestId(`grant-revoke-${grantId}`).click();
	await expect(page.getByText('This ends the grant of an erased requester.')).toBeVisible();
	await expect(page.locator('main')).not.toContainText(grant!.requesterId);

	await gotoAdmin(page, `/en/admin/grants/${grantId}`);
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Erased requester');
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText('Erased requester');
	expect(await openConfirm(page, 'grant-revoke')).toBe(
		'This ends the grant of an erased requester. This cannot be undone.'
	);
	await expect(page.getByTestId(`grant-waive-${slug}`)).toHaveCount(0);
	await expect(page.locator('body')).not.toContainText(grant!.requesterId);
});
