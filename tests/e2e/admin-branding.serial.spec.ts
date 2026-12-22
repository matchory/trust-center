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

	// On a surface too dark to save, the sentence about the accent being
	// readable on it would not be true; the surface's own reason shows instead.
	await page.getByTestId('branding-surface-color').fill('#333333');
	await expect(page.getByTestId('branding-contrast-surface')).toBeVisible();
	await expect(readout).not.toContainText('lesbar ist');
});

test('a save with the colours untouched keeps them and the readout', async ({ page }) => {
	// The owner's report: saving only the organisation name turned the readout
	// into "NaN:1" and every picker black. The form's reset after a successful
	// save emptied the hex fields and the page's colour state followed them.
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

	// Half-typed: no verdict and no number, and the field says what it wants.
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

	// Real radios in a named group: the choice is reachable by role and name.
	await expect(page.getByRole('group', { name: 'Ecken' })).toBeVisible();
	await page.getByTestId('branding-cornerStyle-crisp').click();
	await page.getByTestId('branding-bodyWeight-light').click();
	await expect(page.getByRole('radio', { name: /Scharf/ })).toBeChecked();

	await page.getByTestId('branding-save').click();
	await expect(page.getByTestId('branding-saved')).toBeVisible();
	// Kept across the save rather than reset to what the page was rendered with.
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

test('the heading hint names the heading the portal would show', async ({ page }) => {
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	// The real result, never a bracketed placeholder that, with the default
	// name, would have read "Trust Center Trust Center".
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
	await page.getByTestId('branding-cornerStyle-crisp').click();
	await page.getByTestId('branding-bodyWeight-light').click();
	await page.getByTestId('branding-security-contact').fill('security@acme.example');
	await page.getByTestId('branding-vulnerability-policy').fill('https://acme.example/policy');
	await page.getByTestId('branding-status-page').fill('https://status.acme.example');
	await page.getByTestId('branding-save').click();
	await expect(page.getByTestId('branding-saved')).toBeVisible();

	// A second save from a fresh load, touching nothing: what the form shows is
	// what the first save stored, and the second must not reset any of it.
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
	// It renewed security.txt (below) and changed nothing else, so the log
	// gains no "changed the appearance settings, 0 changes".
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

	// Before any request: the tile draws the chosen file from an object URL.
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

	// Declined: nothing is sent. Counted, because a removal still in flight
	// would leave the database as it was for a moment too.
	const removals: string[] = [];
	page.on('request', (request) => {
		if (request.method() === 'POST' && request.url().includes('?/removeLogo')) {
			removals.push(request.url());
		}
	});
	expect(await openConfirm(page, 'branding-logo-remove')).toMatch(
		/^Das Logo jetzt entfernen\? Im Kopf des öffentlichen Trust Centers steht dann „.+“ an seiner Stelle\.$/
	);
	// Then a save, which is sent, so the count is read after a request that
	// did go out rather than after nothing at all.
	await submitAndWait(page, 'branding-save', '?/save');
	expect(removals).toEqual([]);
	expect((await currentBranding()).logoStorageKey).toBeTruthy();

	// An edit the operator has not saved, which the removal must not lose.
	const name = page.getByTestId('branding-organization-name');
	await name.fill('Unsaved GmbH');

	await submitAndWait(page, 'branding-logo-remove-confirm', '?/removeLogo');
	expect(removals).toHaveLength(1);

	await expect(page.getByTestId('branding-logo-preview')).toContainText('Noch kein Logo');
	await expect(page.getByTestId('branding-logo-remove')).toHaveCount(0);
	await expect(name).toHaveValue('Unsaved GmbH');
	expect((await currentBranding()).logoStorageKey ?? null).toBeNull();
	// The sidebar draws it from the root layout's data, reloaded on its own.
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
	// The e2e server reads Google's list from tests/fixtures/google-fonts/list.json.
	await signInAsAdmin(page);
	await gotoAdmin(page, '/de/admin/settings/branding');

	const picker = page.getByTestId('branding-font-google');
	await expect(picker).toHaveAttribute('role', 'combobox');
	const options = page.getByTestId('branding-font-google-option');

	await picker.fill('int');
	await expect(picker).toHaveAttribute('aria-expanded', 'true');
	// Most used first, with each family's category.
	await expect(options).toHaveText([/^Inter\s*Serifenlos$/, /^Inter Tight\s*Serifenlos$/]);

	await picker.press('ArrowDown');
	await picker.press('ArrowDown');
	await expect(picker).toHaveAttribute('aria-activedescendant', /-1$/);
	await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
	await picker.press('ArrowUp');
	await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');

	// Enter picks rather than submitting the branding form.
	const saves: string[] = [];
	page.on('request', (request) => {
		if (request.method() === 'POST') saves.push(request.url());
	});
	await picker.press('Enter');
	await expect(picker).toHaveValue('Inter');
	await expect(page.getByTestId('branding-font-google-chosen')).toContainText('Inter wird beim');
	await expect(page.locator('input[type=hidden][name=googleFamily]')).toHaveValue('Inter');
	expect(saves).toEqual([]);

	// Escape closes the list; typing on drops the choice.
	await picker.fill('Lo');
	await expect(options).toHaveText([/^Lora/]);
	await picker.press('Escape');
	await expect(page.getByTestId('branding-font-google-list')).toBeHidden();
	await expect(page.locator('input[type=hidden][name=googleFamily]')).toHaveCount(0);
});

/** Starts a test from no typeface, whatever an earlier one stored. */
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

	// Behind a button, after the picker; the drop target takes focus as it appears.
	await page.getByTestId('branding-font-upload-toggle').click();
	const files = page.getByTestId('branding-font-files');
	await expect(files).toBeFocused();
	// A TrueType and a WOFF 1.0 file: both are stored re-wrapped as WOFF2,
	// which the browser below has to be able to load.
	await files.setInputFiles([font('fixture-serif-400.ttf'), font('fixture-serif-700.woff')]);
	await expect(page.getByTestId('branding-font-files-chosen')).toContainText(
		'fixture-serif-700.woff'
	);

	await submitAndWait(page, 'branding-save', '?/save');
	await expect(page.getByTestId('branding-saved')).toBeVisible();

	// No weight was named anywhere: both were read from the files.
	await expect(page.getByTestId('branding-font-face-400')).toContainText('Normal 400');
	await expect(page.getByTestId('branding-font-face-700')).toContainText('Fett 700');
	await expect(page.getByTestId('branding-font-face-700')).toContainText('fixture-serif-700.woff');
	// The sample is drawn in this Trust Center's own copy of the faces.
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
	// The row is gone; focus went to what else removes a face.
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

	// Still open from the first upload.
	await page
		.getByTestId('branding-font-files')
		.setInputFiles([font('fixture-sans-variable-normal.woff2')]);
	await submitAndWait(page, 'branding-save', '?/save');

	await expect(page.getByTestId('branding-font-error')).toHaveText(
		'„fixture-sans-variable-normal.woff2“ deckt dieselbe Stärke und denselben Stil ab wie „fixture-serif-400.woff2“.'
	);
	// The refusal keeps the drop target open, and points the field at it.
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
