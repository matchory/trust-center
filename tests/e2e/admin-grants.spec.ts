import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { eq } from 'drizzle-orm';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, accessGroup, ndaTemplateVersion } from '../../src/lib/server/db/schema';
import { gateGrantBehind, seedAgreement, seedInertGrant, seedRequester } from '../setup/fixtures';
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
	// A document asking for the agreement: what a grant owes, and so whether it
	// reads as blocked, follows the documents' current agreements.
	await gateGrantBehind(db, { grantId, templateId });

	return { grantId, templateId, email };
}

test('a grant has a detail view, and it holds what the narrow table sheds', async ({ page }) => {
	// `GRANT-DETAIL-MISSING`: A9 sheds Firma and Erteilt "into the detail view",
	// and until this route existed they were shed into nowhere.
	const { grantId, templateId, email } = await inertGrant();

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
	// And what it asks for now, from its documents rather than from that record.
	await expect(page.getByTestId('grant-detail-current')).toContainText('Noch nicht zugestimmt');
	await expect(page.getByTestId('grant-detail-due')).toBeVisible();

	await db
		.update(accessGroup)
		.set({ ndaTemplateId: null })
		.where(eq(accessGroup.ndaTemplateId, templateId));
	await gotoAdmin(page, `/en/admin/grants/${grantId}`);
	await expect(page.getByTestId('grant-detail-current')).toHaveText('No agreement is needed.');
	// Nobody has anything to agree to, so neither the badge nor a date says so.
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Ready to start');
	await expect(page.getByTestId('grant-detail-due')).toHaveCount(0);
	await expect(page.getByTestId('grant-detail-requirements')).toContainText('Required');
	await gotoAdmin(page, '/en/admin/grants');
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Ready to start');
});

test('a grant id that is not a uuid is a 404, not a 500', async ({ page }) => {
	// An unvalidated parameter reaches Postgres as a cast error, and the page
	// that should have said no 500s instead (precedent: ?/revoke).
	await signInAsAdmin(page);

	const response = await page.goto('/de/admin/grants/not-a-uuid');

	expect(response?.status()).toBe(404);
});

test('a blocked grant says so in its badge and in a row of its own', async ({ page }) => {
	// §4's first drift, on A4: the agreement was renderable when the grant was
	// minted and stopped being so afterwards. §5.3: the problem gets its own
	// full-width row directly under the grant it belongs to — never a red
	// sentence squeezed into a cell.
	const { grantId, templateId } = await inertGrant();
	await db
		.update(ndaTemplateVersion)
		.set({ retiredAt: new Date() })
		.where(eq(ndaTemplateVersion.templateId, templateId));

	try {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/grants');

		await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Blockiert');
		// The sub-row's id is the row's plus `-problem`: `DataTable` composes row ids
		// with no `-row-` segment, so reusing the row's own would make every
		// existing row assertion a strict-mode violation.
		await expect(page.getByTestId(`grant-${grantId}-problem`)).toBeVisible();
		// The blocked sentence kept its id when it moved out of the cell (spec §10).
		await expect(page.getByTestId(`grant-blocked-${grantId}`)).toBeVisible();

		// A blocked grant is live, so it rests under *Active* — which is where an
		// operator meets it, and where its badge and sub-row say what is wrong.
		//
		// There is no Blocked pill any more. A4 draws none (phase 6), and the filter
		// was a fourth way of saying what the badge, the sub-row and the Overview's
		// own tile already say.
		await expect(page.getByTestId(`grant-${grantId}`)).toBeVisible();

		// The segments still carry their state in the query string, and it still
		// survives a reload — §11 asks for that assertion, on whichever pills exist.
		await page.getByTestId('grant-segment-ended').click();
		await expect(page).toHaveURL(/\?segment=ended$/);
		await page.reload();
		await expect(page.getByTestId('grant-segment-ended')).toHaveAttribute('aria-current', 'true');
	} finally {
		// Left behind the agreement nobody can accept, the document refuses every
		// invitation to its whole tier, which other specs send in parallel.
		await db
			.update(accessGroup)
			.set({ ndaTemplateId: null })
			.where(eq(accessGroup.ndaTemplateId, templateId));
	}
});

test('a revoked grant stays visible, struck through, with the date it ended', async ({ page }) => {
	// §9.3, and the reason: these screens get printed into audit packs.
	const { grantId } = await inertGrant();
	await db.update(accessGrant).set({ revokedAt: new Date() }).where(eq(accessGrant.id, grantId));

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	const row = page.getByTestId(`grant-${grantId}`);
	await expect(row).toBeVisible();
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Widerrufen');
	await expect(page.getByTestId(`grant-revoked-${grantId}`)).toContainText('Widerrufen am');
	// Struck through, which is how the row reads as ended rather than as one of
	// the live ones it sits between.
	await expect(row).toHaveClass(/line-through/);
});

test('the grants list links each row to its detail view', async ({ page }) => {
	const { grantId, email } = await inertGrant();

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');

	// `exact`: the row's Open action is named "Öffnen: {email}", and a substring
	// match would find both links.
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

	// Well formed, so length is the only thing refusing it: it stays in the
	// field with the reason rather than becoming a chip, and holds the send
	// back. The server's own refusal is `invite-action.test.ts`'s.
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
	// Nothing has begun, so the sentence does not speak of downloads that end.
	await expect(
		page.getByText(`The access approved for ${inList.email} will not begin.`)
	).toBeVisible();
	await page.getByTestId(`grant-revoke-${inList.grantId}-confirm`).click();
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
	// Past its deadline, asked for nothing any more: the job starts it.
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
