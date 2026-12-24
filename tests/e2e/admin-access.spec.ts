import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures';
import { eq, like } from 'drizzle-orm';
import { createGrant, grantDefaultDaysSetting } from '../../src/lib/server/access/grants';
import { createRule } from '../../src/lib/server/access/rules';
import { ruleTiers } from '../../src/lib/server/access/scope';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessGrant, accessRule, requester, setting } from '../../src/lib/server/db/schema';
import AxeBuilder from '@axe-core/playwright';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';
import { BY, seedDocument } from '../setup/fixtures';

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
	await db.delete(accessRule).where(like(accessRule.pattern, '%.e2e-rule.example'));
	await db.delete(accessRule).where(eq(accessRule.pattern, '*.github.io'));
	// A global setting: every other spec shares it.
	await db.delete(setting).where(eq(setting.key, grantDefaultDaysSetting.key));
	await closeDb();
});

async function seedGrant(): Promise<{ grantId: string; email: string }> {
	const slug = `grant-${randomUUID()}`;
	const email = `${slug}@grants.example`;

	const [person] = await db
		.insert(requester)
		.values({
			email,
			name: 'E2E Grantee',
			company: 'Acme',
			companyDomain: 'grants.example',
			locale: 'de'
		})
		.returning({ id: requester.id });

	const { grantId } = await createGrant(db, {
		requesterId: person!.id,
		requestId: null,
		// Not the whole tier: that covers, and is blocked by, documents other specs publish.
		documentIds: [await seedDocument(db, { slug, tier: 'request', status: 'draft' })],
		tiers: [],
		groupIds: [],
		termDays: 30,
		expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
		acceptanceDueAt: null
	});

	return { grantId, email };
}

test('a new rule appears in the list and is stored as written', async ({ page }) => {
	const pattern = `${randomUUID().slice(0, 8)}.e2e-rule.example`;

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/rules/new');

	await page.getByTestId('rule-pattern').fill(pattern);
	await page.getByTestId('rule-action').selectOption('auto_approve');
	await page.getByTestId('rule-tier-request').check();
	await page.getByTestId('rule-tier-nda').check();
	await page.getByTestId('rule-priority').fill('10');
	await page.getByTestId('rule-note').fill('E2E');
	await page.getByTestId('rule-create').click();

	await expect(page).toHaveURL(/\/de\/admin\/rules$/);
	await expect(page.getByText(pattern)).toBeVisible();

	const [row] = await db.select().from(accessRule).where(eq(accessRule.pattern, pattern));
	expect(row).toMatchObject({ action: 'auto_approve', priority: 10 });
	expect(await ruleTiers(db, row!.id)).toEqual(['nda', 'request']);
});

test('deleting a rule says which requests it stops deciding, then deletes it', async ({ page }) => {
	const pattern = `${randomUUID().slice(0, 8)}.e2e-rule.example`;
	const id = await createRule(
		db,
		{
			pattern,
			action: 'review',
			tiers: [],
			priority: 100,
			requiredLabelId: null,
			note: null
		},
		BY
	);

	await signInAsAdmin(page);
	await gotoAdmin(page, `/de/admin/rules/${id}`);

	await page.getByTestId('rule-delete').click();
	await expect(
		page.getByText(`Neue Anfragen von Adressen, die zu ${pattern} passen, entscheidet diese Regel`)
	).toBeVisible();
	await page.getByTestId('rule-delete-confirm').click();

	await expect(page).toHaveURL(/\/de\/admin\/rules$/);
	await expect(page.getByTestId('admin-announcement')).toHaveText('„Löschen“ wurde ausgeführt.');
	expect(await db.select().from(accessRule).where(eq(accessRule.id, id))).toHaveLength(0);
});

test('a pattern that could never match is refused at entry', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/rules/new');

	await page.getByTestId('rule-pattern').fill('*.example');
	await page.getByTestId('rule-create').click();

	await expect(page.getByTestId('error-pattern')).toBeVisible();
	expect(
		await db.select().from(accessRule).where(eq(accessRule.pattern, '*.example'))
	).toHaveLength(0);
});

test('a wildcard over a public suffix is refused, and one already stored is marked', async ({
	page
}) => {
	const act = { pattern: '*.github.io', action: 'review' as const, tiers: [], priority: 9000 };
	const flagged = await createRule(db, { ...act, requiredLabelId: null, note: null }, BY);
	const plain = await createRule(
		db,
		{
			...act,
			pattern: `*.${randomUUID().slice(0, 8)}.e2e-rule.example`,
			requiredLabelId: null,
			note: null
		},
		BY
	);

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/rules/new');
	await page.getByTestId('rule-pattern').fill('*.co.uk');
	await page.getByTestId('rule-create').click();

	await expect(page.getByTestId('error-pattern')).toContainText('*.acme.co.uk statt *.co.uk');
	expect(await db.select().from(accessRule).where(eq(accessRule.pattern, '*.co.uk'))).toHaveLength(
		0
	);

	await gotoAdmin(page, '/de/admin/rules');
	await expect(page.getByTestId(`rule-warning-${flagged}`)).toContainText('Unter github.io');
	await expect(page.getByTestId(`rule-pattern-${plain}`)).toBeVisible();
	await expect(page.getByTestId(`rule-warning-${plain}`)).toHaveCount(0);
});

test('revoking a grant shows it as revoked and stamps the row', async ({ page }) => {
	const { grantId, email } = await seedGrant();

	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/grants');
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Aktiv');

	await page.getByTestId(`grant-actions-${grantId}`).click();
	await page.getByTestId(`grant-revoke-${grantId}`).click();
	await expect(
		page.getByText(`${email} kann ab sofort keine Dokumente dieser Freigabe mehr herunterladen`)
	).toBeVisible();
	await page.getByTestId(`grant-revoke-${grantId}-confirm`).click();
	await expect(page.getByTestId(`grant-state-${grantId}`)).toHaveText('Widerrufen');

	const [row] = await db.select().from(accessGrant).where(eq(accessGrant.id, grantId));
	expect(row!.revokedAt).not.toBeNull();
	expect(row!.revokedByStaffId).not.toBeNull();

	await expect(page.getByTestId(`grant-open-${grantId}`)).toBeVisible();
	await expect(page.getByTestId(`grant-actions-${grantId}`)).toHaveCount(0);
});

test('a row with several actions keeps them in a menu a keyboard can work', async ({ page }) => {
	const { grantId, email } = await seedGrant();

	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/grants');

	const trigger = page.getByTestId(`grant-actions-${grantId}`);
	const open = page.getByTestId(`grant-open-${grantId}`);
	await expect(open).toBeHidden();
	await expect(trigger).toHaveAccessibleName('More actions');

	await trigger.focus();
	await page.keyboard.press('Enter');
	await expect(open).toBeVisible();
	await expect(page.getByTestId(`grant-revoke-${grantId}`)).toBeVisible();

	// Without an anchor named for this menu, some browsers put the popover in the window's corner.
	const menu = page.locator(':popover-open');
	await expect(trigger).toHaveCSS('anchor-name', /^--row-menu-/);
	await expect(menu).toHaveCSS(
		'position-anchor',
		await trigger.evaluate((element) => getComputedStyle(element).getPropertyValue('anchor-name'))
	);
	const button = (await trigger.boundingBox())!;
	const placed = (await menu.boundingBox())!;
	expect(Math.abs(placed.x + placed.width - (button.x + button.width))).toBeLessThanOrEqual(2);
	const below = placed.y - (button.y + button.height);
	const above = button.y - (placed.y + placed.height);
	expect(
		(below >= 0 && below <= 8) || (above >= 0 && above <= 8),
		`menu at ${JSON.stringify(placed)} is not next to its button at ${JSON.stringify(button)}`
	).toBe(true);

	await page.keyboard.press('Tab');
	await expect(open).toBeFocused();
	await expect(open).toHaveAccessibleName(`Open: ${email}`);

	const { violations } = await new AxeBuilder({ page })
		.include('table')
		.withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
		.analyze();
	expect(violations.map((violation) => violation.id)).toEqual([]);

	await page.keyboard.press('Escape');
	await expect(open).toBeHidden();
	await expect(trigger).toBeFocused();
});

test('the grant duration setting overrides the environment default', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/access');

	await page.getByTestId('access-grant-default-days').fill('14');
	await page.getByTestId('access-save').click();
	await expect(page.getByTestId('access-saved')).toBeVisible();

	await page.reload();
	await expect(page.getByTestId('access-grant-default-days')).toHaveValue('14');
});

test('the rule form names access tiers in words, not as stored values', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/rules/new');

	await expect(page.getByLabel('Auf Anfrage')).toBeChecked();
	await expect(page.getByLabel(/NDA erforderlich/)).not.toBeChecked();
});
