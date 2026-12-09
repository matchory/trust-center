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

// The branding setting is global and other specs read it, so what was there is
// put back whether or not the tests below pass.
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
	// §9.6's one new mechanism, and §2.4's reason for it: an operator choosing a
	// brand colour cannot see that it fails on their own portal until somebody
	// with low vision cannot read it.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const readout = page.getByTestId('branding-contrast');
	await expect(readout).toBeVisible();

	// Near-black on the default light surface passes comfortably.
	await page.getByTestId('branding-primary-color').fill('#111111');
	await expect(readout).toHaveAttribute('data-passes', 'true');
	await expect(readout).toContainText(':1');

	// A pale yellow cannot carry text on white, and the readout has to say so
	// rather than showing a number nobody reads.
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

	// A navigation, not a client-side reset: what comes back is the server's
	// answer, which is the only thing that can be trusted to be what is saved.
	await expect(page.getByTestId('branding-organization-name')).toHaveValue(saved);
});

test('the page says what branding does not affect', async ({ page }) => {
	// The load-bearing half of §9.6's static copy. It is true only while the
	// console's accent is a `--ui-` token and the operator's is `--tc-`, which
	// `tests/unit/theme-tokens.test.ts` is what actually enforces.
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

	// The refusal arrives; its absence of a success line proves nothing.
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

	// A second save from a fresh load, touching nothing: what the form shows is
	// what the first save stored, and the second must not reset any of it.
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
	// The date shown is the file's Expires: a year after the save just made.
	const savedAt = (row?.value as { savedAt: string }).savedAt;
	const expiryYear = new Date(savedAt).getUTCFullYear() + 1;
	await expect(page.getByTestId('branding-security-expires')).toContainText(String(expiryYear));
});

test('the preview opens the portal home in a new tab', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	// A new tab, so unsaved edits on this page survive looking at the portal.
	const preview = page.getByTestId('branding-preview');
	await expect(preview).toHaveAttribute('href', /^\/de\/?$/);
	await expect(preview).toHaveAttribute('target', '_blank');
	await expect(preview).toHaveAttribute('rel', /noopener/);
});
