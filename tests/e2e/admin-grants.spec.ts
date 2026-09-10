import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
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

/**
 * A live grant waiting on one agreement, built through the server modules
 * rather than the admin forms: what these cases are about is the grants screen,
 * and driving nine editors to reach it would make them a test of the editors.
 *
 * Both enabled locales get a body — this deployment runs `LOCALES=de,en`, and a
 * version missing one is not renderable, which is the state the *blocked* case
 * has to create on purpose rather than by accident.
 */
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
	// `GRANT-DETAIL-MISSING`: A9 sheds Firma and Erteilt "into the detail view",
	// and until this route existed they were shed into nowhere.
	const { grantId, email } = await inertGrant();

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/grants/${grantId}`);

	await expect(page.getByTestId('grant-detail-granted')).not.toBeEmpty();
	await expect(page.getByTestId('grant-detail-company')).not.toBeEmpty();
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Zustimmung ausstehend');
	// The record segment is the route's to supply, and its text is the same
	// string the <h1> shows, so the bar and the heading cannot disagree (§7.3).
	await expect(page.getByTestId('admin-breadcrumb-record')).toHaveText(email);

	// The frozen set, with each agreement's disposition — the half of a decision
	// an auditor asks about.
	await expect(page.getByTestId('grant-detail-requirements')).toContainText('Erforderlich');
});

test('a grant id that is not a uuid is a 404, not a 500', async ({ page }) => {
	// An unvalidated parameter reaches Postgres as a cast error, and the page
	// that should have said no 500s instead (precedent: ?/revoke).
	await signInAsAdmin(page);

	const response = await page.goto('/de/admin/grants/not-a-uuid');

	expect(response?.status()).toBe(404);
});
