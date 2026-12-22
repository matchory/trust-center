import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { setting } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
let hadRow = false;
let previous: unknown;

// The branding setting is global and other specs read it.
test.beforeAll(async () => {
	({ db, close: closeDb } = createDb(databaseUrl));
	const [row] = await db.select().from(setting).where(eq(setting.key, 'branding'));
	hadRow = Boolean(row);
	previous = row?.value;
});

test.afterAll(async () => {
	if (hadRow) {
		await db.update(setting).set({ value: previous }).where(eq(setting.key, 'branding'));
	} else {
		await db.delete(setting).where(eq(setting.key, 'branding'));
	}
	await closeDb();
});

test('the contrast readout answers as the operator picks a colour', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const readout = page.getByTestId('branding-contrast');
	await expect(readout).toBeVisible();

	await page.getByTestId('branding-primary-color').fill('#111111');
	await expect(readout).toHaveAttribute('data-passes', 'true');
	await expect(readout).toContainText(':1');

	await page.getByTestId('branding-primary-color').fill('#ffee88');
	await expect(readout).toHaveAttribute('data-passes', 'false');
});

test('discard returns the form to what is saved', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const name = page.getByTestId('branding-organization-name');
	const saved = await name.inputValue();
	await name.fill('Discarded GmbH');

	await page.getByTestId('branding-discard').click();

	await expect(page.getByTestId('branding-organization-name')).toHaveValue(saved);
});

test('the page says what branding does not affect', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	await expect(page.getByTestId('branding-affects')).toContainText('Verwaltungsbereich');
});

test('a colour that no text can sit on is refused, and nothing is saved', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	await page.getByTestId('branding-action-same').uncheck();
	await page.getByTestId('branding-action-color').fill('#808080');
	await page.getByTestId('branding-ink-color').fill('#707070');
	await page.getByTestId('branding-save').click();

	await expect(page.getByTestId('branding-issue-actionColor')).toBeVisible();
	await expect(page.getByTestId('branding-saved')).toHaveCount(0);

	const [row] = await db.select().from(setting).where(eq(setting.key, 'branding'));
	expect(JSON.stringify(row?.value ?? {})).not.toContain('#808080');
});

test('an orange action colour with navy text saves and reaches /branding.css', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	await page.getByTestId('branding-action-same').uncheck();
	await page.getByTestId('branding-action-color').fill('#e89500');
	await page.getByTestId('branding-ink-color').fill('#00162e');
	await page.getByTestId('branding-save').click();

	await expect(page.getByTestId('branding-saved')).toBeVisible();

	const css = await page.request.get('/branding.css');
	expect(await css.text()).toContain('--ui-light-action: #e89500');
});

test('saving twice keeps every theme field', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	await page.getByTestId('branding-action-same').uncheck();
	await page.getByTestId('branding-action-color').fill('#e89500');
	await page.getByTestId('branding-ink-color').fill('#00162e');
	await page.getByTestId('branding-corner-style').selectOption('crisp');
	await page.getByTestId('branding-body-weight').selectOption('light');
	await page.getByTestId('branding-security-contact').fill('security@acme.example');
	await page.getByTestId('branding-vulnerability-policy').fill('https://acme.example/policy');
	await page.getByTestId('branding-status-page').fill('https://status.acme.example');
	await page.getByTestId('branding-save').click();
	await expect(page.getByTestId('branding-saved')).toBeVisible();

	await gotoAdmin(page, '/de/admin/settings/branding');
	await page.getByTestId('branding-save').click();
	await expect(page.getByTestId('branding-saved')).toBeVisible();

	const [row] = await db.select().from(setting).where(eq(setting.key, 'branding'));
	expect(row?.value).toMatchObject({
		actionColor: '#e89500',
		inkColor: '#00162e',
		cornerStyle: 'crisp',
		bodyWeight: 'light',
		securityContactEmail: 'security@acme.example',
		vulnerabilityPolicyUrl: 'https://acme.example/policy',
		statusPageUrl: 'https://status.acme.example'
	});
	const savedAt = (row?.value as { savedAt: string }).savedAt;
	const expiryYear = new Date(savedAt).getUTCFullYear() + 1;
	await expect(page.getByTestId('branding-security-expires')).toContainText(String(expiryYear));
});

test('the preview opens the portal home in a new tab', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const preview = page.getByTestId('branding-preview');
	await expect(preview).toHaveAttribute('href', /^\/de\/?$/);
	await expect(preview).toHaveAttribute('target', '_blank');
	await expect(preview).toHaveAttribute('rel', /noopener/);
});
