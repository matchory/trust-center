import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { expect, test } from './fixtures';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, setting } from '../../src/lib/server/db/schema';
import { gotoAdmin, openConfirm, signInAsAdmin, submitAndWait } from '../helpers/admin';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is not set — see package.json's test:e2e script.");
}

let db: Db;
let closeDb: () => Promise<void>;
let hadRow = false;
let previous: unknown;

// Global, and other specs read it: restored whatever happens below.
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

	await page.getByTestId('branding-surface-color').fill('#333333');
	await expect(page.getByTestId('branding-contrast-surface')).toBeVisible();
	await expect(readout).not.toContainText('lesbar ist');
});

test('a save with the colours untouched keeps them and the readout', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const primary = page.getByTestId('branding-primary-color');
	const before = await primary.inputValue();
	const readout = page.getByTestId('branding-contrast');
	const ratio = await readout.textContent();

	await page.getByTestId('branding-save').click();
	await expect(page.getByTestId('branding-saved')).toBeVisible();

	await expect(primary).toHaveValue(before);
	await expect(page.getByTestId('branding-primary-color-swatch')).toHaveValue(before);
	await expect(readout).toHaveText(ratio!);
	await expect(readout).not.toContainText('NaN');
});

test('a hex typed into the field is what is saved and reaches /branding.css', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const primary = page.getByTestId('branding-primary-color');

	await primary.fill('#7a1c8');
	await expect(primary).toHaveAttribute('aria-invalid', 'true');
	await expect(page.getByTestId('branding-contrast')).not.toHaveAttribute('data-passes');
	await expect(page.getByTestId('branding-contrast')).toContainText('–:1');

	await primary.fill('#7a1c80');
	await expect(page.getByTestId('branding-primary-color-swatch')).toHaveValue('#7a1c80');
	await page.getByTestId('branding-save').click();
	await expect(page.getByTestId('branding-saved')).toBeVisible();

	const [row] = await db.select().from(setting).where(eq(setting.key, 'branding'));
	expect(row?.value).toMatchObject({ primaryColor: '#7a1c80' });
	const css = await page.request.get('/branding.css');
	expect(await css.text()).toContain('--tc-primary: #7a1c80');
});

test('corners and text weight are chosen by what they look like', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	await expect(page.getByRole('group', { name: 'Ecken' })).toBeVisible();
	await page.getByTestId('branding-cornerStyle-crisp').click();
	await page.getByTestId('branding-bodyWeight-light').click();
	await expect(page.getByRole('radio', { name: /Scharf/ })).toBeChecked();

	await page.getByTestId('branding-save').click();
	await expect(page.getByTestId('branding-saved')).toBeVisible();
	await expect(page.getByRole('radio', { name: /Scharf/ })).toBeChecked();
	await expect(page.getByRole('radio', { name: /Leicht/ })).toBeChecked();

	const css = await (await page.request.get('/branding.css')).text();
	expect(css).toContain('--ui-radius: 4px');
	expect(css).toContain('--ui-body-weight: 300');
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

test('the heading hint names the heading the portal would show', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const [row] = await db.select().from(setting).where(eq(setting.key, 'branding'));
	const name = (row?.value as { organizationName?: string } | undefined)?.organizationName;
	const expected = !name || name === 'Trust Center' ? 'Trust Center' : `${name} Trust Center`;
	await expect(
		page.getByText(`Bleibt das Feld leer, lautet die Überschrift „${expected}“.`).first()
	).toBeVisible();
});

test('a colour that no text can sit on is refused, and nothing is saved', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	await page.getByTestId('branding-action-same').uncheck();
	await page.getByTestId('branding-action-color').fill('#808080');
	await page.getByTestId('branding-ink-color').fill('#707070');
	await page.getByTestId('branding-save').click();

	// The refusal first: a missing success line alone proves nothing.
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
	await page.getByTestId('branding-cornerStyle-crisp').click();
	await page.getByTestId('branding-bodyWeight-light').click();
	await page.getByTestId('branding-security-contact').fill('security@acme.example');
	await page.getByTestId('branding-vulnerability-policy').fill('https://acme.example/policy');
	await page.getByTestId('branding-status-page').fill('https://status.acme.example');
	await page.getByTestId('branding-save').click();
	await expect(page.getByTestId('branding-saved')).toBeVisible();

	const brandingEvents = async () =>
		(
			await db
				.select({ id: auditEvent.id })
				.from(auditEvent)
				.where(eq(auditEvent.action, 'settings.branding.updated'))
		).length;
	const eventsBefore = await brandingEvents();
	await gotoAdmin(page, '/de/admin/settings/branding');
	await page.getByTestId('branding-save').click();
	await expect(page.getByTestId('branding-saved')).toBeVisible();
	expect(await brandingEvents()).toBe(eventsBefore);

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

test('what is changed while a save runs stays, and is what the next save stores', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/en/admin/settings/branding');
	await page.getByTestId('branding-surface-color').fill('#fafafa');
	await page.getByTestId('branding-home-title-en').fill('First');

	let release = () => {};
	const released = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/admin/settings/branding?/save', async (route) => {
		const response = await route.fetch();
		await released;
		await route.fulfill({ response });
	});
	await page.getByTestId('branding-save').click();
	await page.getByTestId('branding-ink-color').fill('#111827');
	await page.getByTestId('branding-home-title-en').fill('Second');
	await page.getByTestId('branding-bodyWeight-light').click();
	await page.getByTestId('branding-logo').setInputFiles(LOGO);

	// The page's data is loaded again after the answer: what is typed then counts too.
	let load = () => {};
	const loaded = new Promise<void>((resolve) => (load = resolve));
	await page.route('**/__data.json*', async (route) => {
		await loaded;
		await route.continue();
	});
	const loading = page.waitForRequest('**/__data.json*');
	release();
	await loading;
	await page.getByTestId('branding-home-title-en').fill('Third');
	for (const colour of ['#ff0000', '#e8f0f2']) {
		await page.getByTestId('branding-surface-color-swatch').evaluate((swatch, value) => {
			(swatch as HTMLInputElement).value = value;
			swatch.dispatchEvent(new Event('input', { bubbles: true }));
		}, colour);
	}
	load();

	await expect(page.getByTestId('branding-saved')).toBeVisible();
	await expect(page.getByTestId('branding-surface-color')).toHaveValue('#e8f0f2');
	await expect(page.getByTestId('branding-ink-color')).toHaveValue('#111827');
	await expect(page.getByTestId('branding-home-title-en')).toHaveValue('Third');
	await expect(page.getByTestId('branding-bodyWeight-light').getByRole('radio')).toBeChecked();
	await expect(page.getByTestId('branding-logo-preview')).toHaveAttribute('data-pending', 'true');

	await page.unroute('**/admin/settings/branding?/save');
	await page.unroute('**/__data.json*');
	await submitAndWait(page, 'branding-save', '?/save');
	const [row] = await db.select().from(setting).where(eq(setting.key, 'branding'));
	expect(row?.value).toMatchObject({
		surfaceColor: '#e8f0f2',
		inkColor: '#111827',
		homeTitle: { en: 'Third' },
		bodyWeight: 'light',
		logoContentType: 'image/svg+xml'
	});
});

test('the preview opens the portal home in a new tab', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const preview = page.getByTestId('branding-preview');
	await expect(preview).toHaveAttribute('href', /^\/de\/?$/);
	await expect(preview).toHaveAttribute('target', '_blank');
	await expect(preview).toHaveAttribute('rel', /noopener/);
});

const LOGO = {
	name: 'logo.svg',
	mimeType: 'image/svg+xml',
	buffer: readFileSync(new URL('../fixtures/theme/logo-light.svg', import.meta.url))
};

test('a chosen logo shows at once, marked as not saved, and as the stored logo once saved', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const preview = page.getByTestId('branding-logo-preview');
	await page.getByTestId('branding-logo').setInputFiles(LOGO);

	await expect(preview.locator('img')).toHaveAttribute('src', /^blob:/);
	await expect(preview).toHaveAttribute('data-pending', 'true');
	await expect(page.getByTestId('branding-logo-unsaved')).toBeVisible();

	await submitAndWait(page, 'branding-save', '?/save');
	await expect(page.getByTestId('branding-saved')).toBeVisible();
	await expect(preview.locator('img')).toHaveAttribute(
		'src',
		/^\/api\/branding\/logo\?v=[0-9a-f]{12}$/
	);
	await expect(preview).not.toHaveAttribute('data-pending');
	await expect(page.getByTestId('branding-logo-unsaved')).toHaveCount(0);
});

test('a file the server would refuse is refused before it is sent', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	await page
		.getByTestId('branding-logo-dark')
		.setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('jpeg') });

	await expect(page.getByTestId('branding-logo-dark-refused')).toBeVisible();
	await expect(page.getByTestId('branding-logo-dark')).toHaveValue('');
	await expect(page.getByTestId('branding-logo-dark-preview')).not.toHaveAttribute('data-pending');
});

test('the remove button removes the logo after a confirmation, keeping unsaved edits', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');
	await page.getByTestId('branding-logo').setInputFiles(LOGO);
	await submitAndWait(page, 'branding-save', '?/save');
	await expect(page.getByTestId('branding-logo-remove')).toBeVisible();

	// Counted: a removal still in flight would leave the database unchanged too.
	const removals: string[] = [];
	page.on('request', (request) => {
		if (request.method() === 'POST' && request.url().includes('?/removeLogo')) {
			removals.push(request.url());
		}
	});
	expect(await openConfirm(page, 'branding-logo-remove')).toMatch(
		/^Das Logo jetzt entfernen\? Im Kopf des öffentlichen Trust Centers steht dann „.+“ an seiner Stelle\.$/
	);
	// A request that does go out, so the count is not read too early.
	await submitAndWait(page, 'branding-save', '?/save');
	expect(removals).toEqual([]);
	expect((await currentBranding()).logoStorageKey).toBeTruthy();

	const name = page.getByTestId('branding-organization-name');
	await name.fill('Unsaved GmbH');

	await submitAndWait(page, 'branding-logo-remove-confirm', '?/removeLogo');
	expect(removals).toHaveLength(1);

	await expect(page.getByTestId('branding-logo-preview')).toContainText('Noch kein Logo');
	await expect(page.getByTestId('branding-logo-remove')).toHaveCount(0);
	await expect(name).toHaveValue('Unsaved GmbH');
	expect((await currentBranding()).logoStorageKey ?? null).toBeNull();
	await expect(page.getByTestId('admin-org').locator('img')).toHaveCount(0);
});

test.describe('branding without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	test('a logo and a typeface are removed only once confirmed', async ({ page }) => {
		await clearTypeface();
		await signInAsAdmin(page);
		await page.goto('/de/admin/settings/branding');
		await page.getByTestId('branding-logo').setInputFiles(LOGO);
		await page.getByTestId('branding-font-files').setInputFiles([font('fixture-serif-400.woff2')]);
		await page.getByTestId('branding-save').click();

		await openConfirm(page, 'branding-logo-remove');
		expect((await currentBranding()).logoStorageKey).toBeTruthy();
		await page.getByTestId('branding-logo-remove-confirm').click();
		await expect(page.getByTestId('branding-logo-remove')).toHaveCount(0);
		expect((await currentBranding()).logoStorageKey ?? null).toBeNull();

		await openConfirm(page, 'branding-font-remove-all');
		await page.getByTestId('branding-font-remove-all-confirm').click();
		await expect(page.getByTestId('branding-font-remove-all')).toHaveCount(0);
	});
});

test('the Google Fonts picker is a combobox driven from the keyboard', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const picker = page.getByTestId('branding-font-google');
	await expect(picker).toHaveAttribute('role', 'combobox');
	const options = page.getByTestId('branding-font-google-option');

	await picker.fill('int');
	await expect(picker).toHaveAttribute('aria-expanded', 'true');
	await expect(options).toHaveText([/^Inter\s*Serifenlos$/, /^Inter Tight\s*Serifenlos$/]);

	await picker.press('ArrowDown');
	await picker.press('ArrowDown');
	await expect(picker).toHaveAttribute('aria-activedescendant', /-1$/);
	await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
	await picker.press('ArrowUp');
	await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');

	const saves: string[] = [];
	page.on('request', (request) => {
		if (request.method() === 'POST') saves.push(request.url());
	});
	await picker.press('Enter');
	await expect(picker).toHaveValue('Inter');
	await expect(page.getByTestId('branding-font-google-chosen')).toContainText('Inter wird beim');
	await expect(page.locator('input[type=hidden][name=googleFamily]')).toHaveValue('Inter');
	expect(saves).toEqual([]);

	await picker.fill('Lo');
	await expect(options).toHaveText([/^Lora/]);
	await picker.press('Escape');
	await expect(page.getByTestId('branding-font-google-list')).toBeHidden();
	await expect(page.locator('input[type=hidden][name=googleFamily]')).toHaveCount(0);

	await picker.fill('');
	await picker.press('ArrowUp');
	await expect(options.last()).toHaveAttribute('aria-selected', 'true');
	await expect(options.last()).toBeInViewport();
	const list = page.getByTestId('branding-font-google-list');
	expect(
		await list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
	).toBeLessThan(8);

	await picker.fill('Xyzzy');
	await picker.press('ArrowDown');
	await picker.press('Enter');
	expect(saves).toEqual([]);
});

test('a family name typed out in full is chosen, whether Enter or Save follows', async ({
	page
}) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');
	const picker = page.getByTestId('branding-font-google');
	const chosen = page.locator('input[type=hidden][name=googleFamily]');
	const options = page.getByTestId('branding-font-google-option');
	const saves: string[] = [];
	page.on('request', (request) => {
		if (request.method() === 'POST') saves.push(request.url());
	});

	await picker.pressSequentially('inter');
	await expect(chosen).toHaveValue('Inter');
	await expect(options).toHaveCount(2);
	await picker.pressSequentially(' t');
	await expect(chosen).toHaveCount(0);
	await picker.fill('inter');
	await picker.press('Enter');
	await expect(picker).toHaveValue('Inter');
	await expect(chosen).toHaveValue('Inter');
	await expect(page.getByTestId('branding-font-google-list')).toBeHidden();
	expect(saves).toEqual([]);
});

async function clearTypeface() {
	const [row] = await db.select().from(setting).where(eq(setting.key, 'branding'));
	if (!row) return;
	const value = { ...(row.value as Record<string, unknown>) };
	delete value.fonts;
	await db
		.update(setting)
		.set({ value: { ...value, fontFaces: [], googleFont: null } })
		.where(eq(setting.key, 'branding'));
}

const font = (name: string) => ({
	name,
	mimeType: 'font/woff2',
	buffer: readFileSync(new URL(`../fixtures/theme/${name}`, import.meta.url))
});

test('two font files dropped at once are mapped by their own weights, and one is removed', async ({
	page,
	request
}) => {
	await clearTypeface();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');
	await expect(page.getByTestId('branding-font-current')).toContainText(
		'Das Portal verwendet die Schrift des Produkts.'
	);

	await page.getByTestId('branding-font-upload-toggle').click();
	const files = page.getByTestId('branding-font-files');
	await expect(files).toBeFocused();
	await files.setInputFiles([font('fixture-serif-400.ttf'), font('fixture-serif-700.woff')]);
	await expect(page.getByTestId('branding-font-files-chosen')).toContainText(
		'fixture-serif-700.woff'
	);

	await submitAndWait(page, 'branding-save', '?/save');
	await expect(page.getByTestId('branding-saved')).toBeVisible();

	await expect(page.getByTestId('branding-font-face-400')).toContainText('Normal 400');
	await expect(page.getByTestId('branding-font-face-700')).toContainText('Fett 700');
	await expect(page.getByTestId('branding-font-face-700')).toContainText('fixture-serif-700.woff');
	const sample = page.getByTestId('branding-font-sample');
	await expect(sample).toBeVisible();
	await expect
		.poll(() => sample.evaluate((el) => getComputedStyle(el).fontFamily))
		.toMatch(/^"?TypefaceSample/);
	const sampleFaces = () =>
		page.evaluate(() =>
			[...document.fonts]
				.filter((face) => face.family.includes('TypefaceSample'))
				.map((face) => face.status)
		);
	await expect.poll(sampleFaces).toEqual(['loaded', 'loaded']);

	const css = await (await request.get('/branding.css')).text();
	expect(css).toMatch(/font-weight: 700;[^}]*url\(\/api\/branding\/font\/700\?v=[0-9a-f]{12}\)/s);

	await openConfirm(page, 'branding-font-remove-700');
	await submitAndWait(page, 'branding-font-remove-700-confirm', '?/removeFont');
	await expect(page.getByTestId('branding-font-remove-all')).toBeFocused();
	await expect(page.getByTestId('branding-font-face-700')).toHaveCount(0);
	await expect(page.getByTestId('branding-font-face-400')).toBeVisible();
	const stored = (await currentBranding()) as { fontFaces?: { weight: { min: number } }[] };
	expect(stored.fontFaces?.map((face) => face.weight.min)).toEqual([400]);
});

test('a font file that repeats a stored weight is refused in a sentence naming both', async ({
	page
}) => {
	await clearTypeface();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');
	await page.getByTestId('branding-font-upload-toggle').click();
	await page.getByTestId('branding-font-files').setInputFiles([font('fixture-serif-400.woff2')]);
	await submitAndWait(page, 'branding-save', '?/save');
	await expect(page.getByTestId('branding-font-face-400')).toBeVisible();

	await page
		.getByTestId('branding-font-files')
		.setInputFiles([font('fixture-sans-variable-normal.woff2')]);
	await submitAndWait(page, 'branding-save', '?/save');

	await expect(page.getByTestId('branding-font-error')).toHaveText(
		'„fixture-sans-variable-normal.woff2“ deckt dieselbe Stärke und denselben Stil ab wie „fixture-serif-400.woff2“.'
	);
	await expect(page.getByTestId('branding-font-files')).toHaveAttribute('aria-invalid', 'true');
});

test('font files past one save’s limit are refused as they are chosen, not sent', async ({
	page
}) => {
	await clearTypeface();
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');
	await page.getByTestId('branding-font-upload-toggle').click();
	const files = page.getByTestId('branding-font-files');
	await files.setInputFiles(
		Array.from({ length: 8 }, (_, index) => ({
			name: `face-${index}.ttf`,
			mimeType: 'font/ttf',
			buffer: Buffer.alloc(4_000_000)
		}))
	);

	await expect(page.getByTestId('branding-font-error')).toContainText('zusammen größer als 30 MB');
	await expect(files).toHaveValue('');
	await files.setInputFiles([font('fixture-serif-400.woff2')]);
	await expect(page.getByTestId('branding-font-files-chosen')).toContainText('fixture-serif-400');
	await expect(page.getByTestId('branding-font-error')).toHaveCount(0);
});

async function currentBranding() {
	const [row] = await db.select().from(setting).where(eq(setting.key, 'branding'));
	return (row?.value ?? {}) as { logoStorageKey?: string | null };
}
