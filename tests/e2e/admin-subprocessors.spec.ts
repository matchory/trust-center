import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import {
	createSubprocessor,
	getSubprocessorForAdmin,
	setSubprocessorTranslation,
	updateSubprocessor
} from '../../src/lib/server/content/subprocessors';
import { createDb } from '../../src/lib/server/db';
import { auditEvent, subprocessor } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait, openConfirm } from '../helpers/admin';
import { editDuringSave, saveKeepingForm } from '../helpers/editor';
import { gotoBeforeScripts } from '../helpers/hydration';

// The logo lookup is answered by `page.route`: no test here may reach a network.
function openDb() {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const ids: string[] = [];
	return {
		db,
		ids,
		async close() {
			try {
				if (ids.length > 0) await db.delete(subprocessor).where(inArray(subprocessor.id, ids));
			} finally {
				await close();
			}
		}
	};
}

type Fixture = ReturnType<typeof openDb>;

async function seed({ db, ids }: Fixture) {
	const suffix = randomUUID().slice(0, 8);
	const name = `Hetzner ${suffix}`;
	const slug = `hetzner-${suffix}`;
	const id = await createSubprocessor(db, {
		slug,
		name,
		legalEntity: 'Hetzner Online GmbH',
		country: 'DE',
		region: 'Falkenstein',
		hostingProvider: null,
		dpaUrl: null,
		startedAt: null,
		endedAt: null
	});
	ids.push(id);
	return { id, slug, name, suffix };
}

async function row(db: Fixture['db'], id: string) {
	const [found] = await db.select().from(subprocessor).where(eq(subprocessor.id, id));
	return found!;
}

const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64'
);

async function lookupAnswers(page: Page, answers: Record<string, 'logo' | 'none'>) {
	const asked: string[] = [];
	await page.route('**/admin/subprocessors/logo', async (route) => {
		const { domain } = route.request().postDataJSON() as { domain: string };
		asked.push(domain);
		if (answers[domain] === 'logo') {
			await route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
		} else {
			await route.fulfill({ status: 404, json: { reason: 'not-found' } });
		}
	});
	return asked;
}

test.describe('subprocessor editor', () => {
	test('one save writes the details, the location and both languages', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, suffix } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/subprocessors/${id}`);

			await page.getByTestId('subprocessor-name').fill(`Hetzner Cloud ${suffix}`);
			await page.getByTestId('subprocessor-hosting-provider').fill('Hetzner');
			await page.getByTestId('subprocessor-started-at').fill('2025-02-01');
			await page.getByTestId('subprocessor-country').selectOption({ label: '🇫🇮 Finnland' });
			await page.getByTestId('subprocessor-region').fill('Helsinki');
			await page.getByTestId('translation-purpose-de').fill(`Hosting ${suffix}`);
			await page.getByTestId('translation-datacategories-de').fill('Alle Kundendaten');
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-purpose-en').fill(`Hosting ${suffix}`);
			await page.getByTestId('translation-datacategories-en').fill('All customer data');
			await expect(page.getByTestId('save-bar-changes')).toContainText('9 ungespeicherte');
			await submitAndWait(page, 'save-bar-save', '?/save');

			const saved = await row(fx.db, id);
			expect(saved).toMatchObject({
				name: `Hetzner Cloud ${suffix}`,
				hostingProvider: 'Hetzner',
				country: 'FI',
				region: 'Helsinki',
				startedAt: new Date('2025-02-01T00:00:00Z')
			});
			await gotoAdmin(page, `/de/admin/subprocessors/${id}`);
			await expect(page.getByTestId('subprocessor-country')).toHaveValue('FI');
			await page.getByTestId('locale-tab-en').click();
			await expect(page.getByTestId('translation-datacategories-en')).toHaveValue(
				'All customer data'
			);

			const events = await fx.db
				.select({ action: auditEvent.action })
				.from(auditEvent)
				.where(and(eq(auditEvent.subjectType, 'subprocessor'), eq(auditEvent.subjectId, id)));
			expect(events.map((event) => event.action).sort()).toEqual([
				'subprocessor.translation.updated',
				'subprocessor.updated'
			]);

			await page.getByTestId('history-all').click();
			await expect(page.getByTestId('audit-filter-subject')).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('a refused save writes nothing', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/subprocessors/${id}`);

			await page.getByTestId('subprocessor-region').fill('Nürnberg');
			await page.getByTestId('locale-tab-en').click();
			await page
				.getByTestId('translation-purpose-en')
				.evaluate((field) => field.removeAttribute('maxlength'));
			await page.getByTestId('translation-purpose-en').fill('x'.repeat(20_001));
			await page.getByTestId('translation-datacategories-en').fill('All');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByText('Der Text in English ist zu lang.')).toBeVisible();

			expect((await row(fx.db, id)).region).toBe('Falkenstein');
		} finally {
			await fx.close();
		}
	});

	test('the rail says where it is listed and what saving does', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, slug } = await seed(fx);
			await signInAsAdmin(page);
			const path = `/de/admin/subprocessors/${id}`;
			await gotoAdmin(page, path);

			const sentence = page.getByTestId('publish-sentence');
			const chip = page.getByTestId('editor-state');
			await expect(sentence).toHaveText(
				'Nicht veröffentlicht. Auch veröffentlicht führt das Portal ihn erst mit Zweck und Datenkategorien; mit beidem auf Deutsch erscheint er in jeder Sprache.'
			);
			await expect(chip).toHaveText('Entwurf');

			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(sentence).toHaveText(
				'Veröffentlicht, aber im Portal nicht aufgeführt, weil Zweck und Datenkategorien fehlen. Mit beidem auf Deutsch erscheint er in jeder Sprache.'
			);
			await expect(chip).toHaveText('Veröffentlicht, nicht gezeigt');

			await page.getByTestId('translation-purpose-de').fill('Hosting');
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern');
			await page.getByTestId('translation-datacategories-de').fill('Alle');
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern, live im Portal');
			await page.getByTestId('save-bar-discard').click();
			await expect(page.getByTestId('save-bar')).toBeHidden();

			await setSubprocessorTranslation(fx.db, id, 'en', {
				purpose: 'Hosting',
				dataCategories: 'All'
			});
			await gotoAdmin(page, path);
			await expect(sentence).toHaveText(
				'Veröffentlicht, aber im Portal nur auf Englisch aufgeführt. Mit Zweck und Datenkategorien auf Deutsch erscheint er in jeder Sprache.'
			);

			await setSubprocessorTranslation(fx.db, id, 'de', {
				purpose: 'Hosting',
				dataCategories: 'Alle'
			});
			await gotoAdmin(page, path);
			await expect(sentence).toHaveText(
				'In der Liste der Unterauftragsverarbeiter im Portal. Was Sie speichern, erscheint dort innerhalb von 60 Sekunden.'
			);
			await expect(chip).toHaveText('Veröffentlicht');
			await expect(page.getByRole('link', { name: 'Im Portal ansehen' })).toHaveAttribute(
				'href',
				`/de/subprocessors#subprocessor-${slug}`
			);

			await updateSubprocessor(fx.db, id, { startedAt: new Date('2099-03-01T00:00:00Z') });
			await gotoAdmin(page, path);
			await expect(chip).toHaveText('Beginn am 01.03.2099');
			await expect(sentence).toHaveText(
				'Im Portal aufgeführt, mit Beginn am 01.03.2099. Was Sie speichern, erscheint dort innerhalb von 60 Sekunden.'
			);
			await page.goto(`/de/subprocessors#subprocessor-${slug}`);
			await expect(page.locator(`#subprocessor-${slug}`)).toContainText('Ab 01.03.2099');

			await updateSubprocessor(fx.db, id, {
				startedAt: new Date('2020-01-01T00:00:00Z'),
				endedAt: new Date('2021-01-01T00:00:00Z')
			});
			await gotoAdmin(page, path);
			await expect(sentence).toHaveText(
				'Im Portal unter den ehemaligen Unterauftragsverarbeitern aufgeführt. Was Sie speichern, erscheint dort innerhalb von 60 Sekunden.'
			);
		} finally {
			await fx.close();
		}
	});

	test('publishing waits for unsaved changes, and leaving with them asks', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			const path = `/de/admin/subprocessors/${id}`;
			await gotoAdmin(page, path);

			await page.getByTestId('subprocessor-region').fill('Nürnberg');
			await expect(page.getByTestId('publish-toggle')).toBeDisabled();

			let asked = 0;
			page.once('dialog', (dialog) => {
				asked++;
				void dialog.dismiss();
			});
			await page
				.getByRole('navigation', { name: 'Verwaltung' })
				.getByRole('link', { name: 'Dokumente', exact: true })
				.click();
			await expect.poll(() => asked).toBe(1);
			await expect(page).toHaveURL(new RegExp(`${path}$`));
		} finally {
			await fx.close();
		}
	});

	test('a stored code the list does not hold is kept', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await fx.db.update(subprocessor).set({ country: 'EU' }).where(eq(subprocessor.id, id));
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/subprocessors/${id}`);

			await expect(page.getByTestId('subprocessor-country')).toHaveValue('EU');
			await expect(
				page.getByTestId('subprocessor-country').locator('option:checked')
			).toContainText('Europäische Union');
			await page.getByTestId('subprocessor-region').fill('Nürnberg');
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await row(fx.db, id)).toMatchObject({ country: 'EU', region: 'Nürnberg' });
		} finally {
			await fx.close();
		}
	});

	test('the address is folded away and warns once published', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await updateSubprocessor(fx.db, id, { published: true });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/subprocessors/${id}`);
			const slug = page.locator('input[name="slug"]');
			await expect(slug).toBeHidden();
			await page.getByTestId('address-edit').click();
			await expect(slug).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('a logo from the website is previewed, stored on save, and removed', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, slug } = await seed(fx);
			await signInAsAdmin(page);
			const asked = await lookupAnswers(page, { 'hetzner.example': 'logo' });
			await gotoAdmin(page, `/de/admin/subprocessors/${id}`);

			const status = page.getByTestId('subprocessor-logo-status');
			await expect(status).toHaveText('Kein Logo');
			await page.getByTestId('subprocessor-domain').fill('https://www.Hetzner.example/de/');
			await page.getByTestId('subprocessor-domain').blur();
			await expect(page.getByTestId('subprocessor-domain')).toHaveValue('www.hetzner.example');
			await expect(status).toHaveText(
				'Auf www.hetzner.example wurde kein Logo gefunden. Sie können eines hochladen.'
			);

			await page.getByTestId('subprocessor-domain').fill('hetzner.example');
			await page.getByTestId('subprocessor-domain').blur();
			await expect(status).toHaveText(
				'Von hetzner.example geholt. Wird beim Speichern übernommen.'
			);
			await expect(page.getByTestId('subprocessor-logo-preview').locator('img')).toBeVisible();
			expect(asked).toEqual(['www.hetzner.example', 'hetzner.example']);
			await expect(page.getByTestId('save-bar-changes')).toHaveText(
				'2 ungespeicherte Änderungen: Website, Logo'
			);
			await submitAndWait(page, 'save-bar-save', '?/save');

			const stored = await row(fx.db, id);
			expect(stored).toMatchObject({
				domain: 'hetzner.example',
				logoContentType: 'image/png',
				logoSource: 'fetched'
			});
			await expect(status).toHaveText('Von der Website des Anbieters.');
			const logo = page.getByTestId('subprocessor-logo-preview').locator('img');
			await expect(logo).toHaveAttribute(
				'src',
				new RegExp(`^/api/subprocessors/${id}/logo\\?v=[0-9a-f]{12}$`)
			);
			await expect(logo).toHaveJSProperty('naturalWidth', 1);

			await page.getByTestId('subprocessor-logo-remove').click();
			await expect(page.getByTestId('save-bar')).toBeVisible();
			await page.getByTestId('subprocessor-logo-undo').click();
			await expect(page.getByTestId('save-bar')).toHaveCount(0);

			await page.getByTestId('subprocessor-logo-remove').click();
			await expect(status).toHaveText('Wird beim Speichern entfernt.');
			await page.getByTestId('save-bar-discard').click();
			await expect(status).toHaveText('Von der Website des Anbieters.');
			await page.getByTestId('subprocessor-logo-remove').click();
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect((await row(fx.db, id)).logoStorageKey).toBeNull();
			await expect(status).toHaveText('Kein Logo');

			await gotoAdmin(page, '/de/admin/subprocessors');
			await expect(page.getByTestId(`subprocessor-no-logo-${slug}`)).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('an uploaded logo shows at once and is not replaced by a lookup', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			const asked = await lookupAnswers(page, { 'hetzner.example': 'logo' });
			await gotoAdmin(page, `/de/admin/subprocessors/${id}`);

			await page
				.getByTestId('subprocessor-logo-file')
				.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
			const status = page.getByTestId('subprocessor-logo-status');
			await expect(status).toHaveText('Wird beim Speichern übernommen.');
			await expect(page.getByTestId('subprocessor-logo-preview').locator('img')).toBeVisible();

			await page.getByTestId('subprocessor-domain').fill('hetzner.example');
			await page.getByTestId('subprocessor-domain').blur();
			await expect(status).toHaveText('Wird beim Speichern übernommen.');
			expect(asked).toEqual([]);

			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await row(fx.db, id)).toMatchObject({
				domain: 'hetzner.example',
				logoSource: 'uploaded'
			});
			await expect(status).toHaveText('Hochgeladen.');

			await page
				.getByTestId('subprocessor-logo-file')
				.setInputFiles({ name: 'x.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') });
			await expect(status).toHaveText('Nur PNG, WebP, ICO oder JPEG bis 512 KB.');

			await page.getByTestId('subprocessor-region').fill('Bayern');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(status).toHaveText('Hochgeladen.');
		} finally {
			await fx.close();
		}
	});

	test('a file chosen while the website is asked is kept', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			let answer!: () => void;
			const held = new Promise<void>((resolve) => (answer = resolve));
			await page.route('**/admin/subprocessors/logo', async (route) => {
				await held;
				await route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
			});
			await gotoAdmin(page, `/de/admin/subprocessors/${id}`);
			await page.getByTestId('subprocessor-domain').fill('hetzner.example');
			await page.getByTestId('subprocessor-domain').blur();
			const lookup = page.getByTestId('subprocessor-logo-lookup');
			await expect(lookup).toBeDisabled();

			const status = page.getByTestId('subprocessor-logo-status');
			await page
				.getByTestId('subprocessor-logo-file')
				.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
			await expect(status).toHaveText('Wird beim Speichern übernommen.');

			const answered = page.waitForResponse('**/admin/subprocessors/logo');
			answer();
			await (await answered).finished();
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await row(fx.db, id)).toMatchObject({ logoSource: 'uploaded' });
		} finally {
			await fx.close();
		}
	});

	test('Enter in a field saves, and leaves the logo where it is', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/subprocessors/${id}`);
			await page
				.getByTestId('subprocessor-logo-file')
				.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('subprocessor-logo-remove')).toBeVisible();

			const name = page.getByTestId('subprocessor-name');
			await name.fill('Umbenannt GmbH');
			const saved = page.waitForResponse((response) => response.url().includes('?/save'), {
				timeout: 5_000
			});
			await name.press('Enter');
			await saved;
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			const after = await row(fx.db, id);
			expect(after.name).toBe('Umbenannt GmbH');
			expect(after.logoStorageKey).not.toBeNull();
		} finally {
			await fx.close();
		}
	});

	test('delete names what is lost, and lands on the list', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, name } = await seed(fx);
			await updateSubprocessor(fx.db, id, { published: true });
			await setSubprocessorTranslation(fx.db, id, 'de', {
				purpose: 'Hosting',
				dataCategories: 'Alle'
			});
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/subprocessors/${id}`);

			const message = await openConfirm(page, 'delete');
			await page.getByTestId('delete-confirm').click();
			await expect(page).toHaveURL(/\/de\/admin\/subprocessors$/);
			expect(message).toBe(
				`Unterauftragsverarbeiter „${name}“ löschen? Er verschwindet aus der Liste im Portal, auch aus der der ehemaligen: Um seine Entfernung festzuhalten, setzen Sie besser ein Ende. Neuigkeiten, die ihn ankündigen, nennen ihn danach nicht mehr. Das lässt sich nicht rückgängig machen.`
			);
			expect(await fx.db.select().from(subprocessor).where(eq(subprocessor.id, id))).toEqual([]);
		} finally {
			await fx.close();
		}
	});
});

test.describe('subprocessor saves', () => {
	async function open(page: Page, fx: Fixture) {
		const { id, name } = await seed(fx);
		await updateSubprocessor(fx.db, id, {
			domain: 'hetzner.example',
			hostingProvider: 'Hetzner',
			startedAt: new Date('2025-02-01')
		});
		for (const locale of ['de', 'en']) {
			await setSubprocessorTranslation(fx.db, id, locale, {
				purpose: `Zweck ${locale}`,
				dataCategories: `Daten ${locale}`
			});
		}
		await signInAsAdmin(page);
		await lookupAnswers(page, { 'logo.example': 'logo' });
		await gotoAdmin(page, '/de/admin/subprocessors');
		await page.getByTestId(`subprocessor-${id}`).getByRole('link').click();
		await expect(page.getByTestId('translation-purpose-de')).toHaveValue('Zweck de');
		return { id, name };
	}

	async function stored(fx: Fixture, id: string) {
		const item = (await getSubprocessorForAdmin(fx.db, id))!;
		return {
			name: item.name,
			country: item.country,
			region: item.region,
			domain: item.domain,
			hostingProvider: item.hostingProvider,
			startedAt: item.startedAt?.toISOString().slice(0, 10),
			logo: item.logo?.source ?? null,
			texts: Object.fromEntries(
				item.translations.map((text) => [text.locale, [text.purpose, text.dataCategories]])
			)
		};
	}

	const logoEvents = async (fx: Fixture, id: string) =>
		(
			await fx.db
				.select({ action: auditEvent.action })
				.from(auditEvent)
				.where(and(eq(auditEvent.subjectType, 'subprocessor'), eq(auditEvent.subjectId, id)))
		)
			.map((event) => event.action)
			.filter((action) => action.includes('logo'));

	const choose = (page: Page, name: string) =>
		page
			.getByTestId('subprocessor-logo-file')
			.setInputFiles({
				name,
				mimeType: 'image/png',
				buffer: Buffer.concat([PNG, Buffer.from(name)])
			});

	const chosen = (page: Page) =>
		page
			.getByTestId('subprocessor-logo-file')
			.evaluate((input) => (input as HTMLInputElement).files!.length);

	test('saves one after the other keep every field and send a logo once', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, name } = await open(page, fx);
			await choose(page, 'logo.png');
			await expect(page.getByTestId('save-bar-changes')).toHaveText(
				'1 ungespeicherte Änderung: Logo'
			);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			expect(await chosen(page)).toBe(0);

			await page.getByTestId('subprocessor-region').fill('Helsinki');
			await saveKeepingForm(page);
			await page.getByTestId('subprocessor-country').selectOption('FI');
			await saveKeepingForm(page);
			await page.getByTestId('translation-purpose-de').fill('Betrieb');
			await saveKeepingForm(page);

			expect(await stored(fx, id)).toEqual({
				name,
				country: 'FI',
				region: 'Helsinki',
				domain: 'hetzner.example',
				hostingProvider: 'Hetzner',
				startedAt: '2025-02-01',
				logo: 'uploaded',
				texts: { de: ['Betrieb', 'Daten de'], en: ['Zweck en', 'Daten en'] }
			});
			expect(await logoEvents(fx, id)).toEqual(['subprocessor.logo_set']);
		} finally {
			await fx.close();
		}
	});

	test('what is edited while a save runs stays, and is not taken for saved', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await open(page, fx);
			const nameField = page.getByTestId('subprocessor-name');
			await nameField.fill('Eins GmbH');
			await editDuringSave(page, () => nameField.fill('Zwei GmbH'), 'Name');
			await editDuringSave(
				page,
				() => page.getByTestId('translation-datacategories-de').fill('Alle'),
				'Datenkategorien (Deutsch)'
			);
			await editDuringSave(page, () => choose(page, 'logo.png'), 'Logo');
			expect(await chosen(page)).toBe(1);
			expect((await stored(fx, id)).logo).toBeNull();

			await editDuringSave(page, () => choose(page, 'other-name.png'), 'Logo');
			expect(await chosen(page)).toBe(1);
			await page.getByTestId('subprocessor-logo-undo').click();
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			await choose(page, 'other-name.png');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			expect(await chosen(page)).toBe(0);
			await page.getByTestId('subprocessor-region').fill('Helsinki');
			await saveKeepingForm(page);

			expect(await stored(fx, id)).toMatchObject({
				name: 'Zwei GmbH',
				region: 'Helsinki',
				logo: 'uploaded',
				texts: { de: ['Zweck de', 'Alle'], en: ['Zweck en', 'Daten en'] }
			});
			expect(await logoEvents(fx, id)).toEqual(['subprocessor.logo_set', 'subprocessor.logo_set']);
		} finally {
			await fx.close();
		}
	});

	test('a website without a logo takes the one fetched for another back', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await open(page, fx);
			const domain = page.getByTestId('subprocessor-domain');
			const status = page.getByTestId('subprocessor-logo-status');
			const preview = page.getByTestId('subprocessor-logo-preview').locator('img');
			const fetched = async () => {
				await domain.fill('logo.example');
				await domain.blur();
				await expect(status).toHaveText('Von logo.example geholt. Wird beim Speichern übernommen.');
				await expect(preview).toBeVisible();
			};

			await fetched();
			await domain.fill('');
			await domain.blur();
			await expect(preview).toHaveCount(0);
			await expect(status).toHaveText('Kein Logo');
			await expect(page.getByTestId('file-chosen')).toHaveText('Noch keine Datei gewählt');

			await fetched();
			await expect(page.getByTestId('file-chosen')).toHaveText('logo.example-logo');
			await domain.fill('none.example');
			await domain.blur();
			await expect(status).toHaveText(
				'Auf none.example wurde kein Logo gefunden. Sie können eines hochladen.'
			);
			await expect(preview).toHaveCount(0);
			expect(await chosen(page)).toBe(0);
			await expect(page.getByTestId('save-bar-changes')).toHaveText(
				'1 ungespeicherte Änderung: Website'
			);
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await stored(fx, id)).toMatchObject({ domain: 'none.example', logo: null });

			// Read as the address already stored, it is no change.
			await domain.fill('https://none.example/');
			await expect(page.getByTestId('save-bar')).toBeVisible();
			await domain.blur();
			await expect(domain).toHaveValue('none.example');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	test('a logo chosen before the page has started is saved', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await open(page, fx);
			const start = await gotoBeforeScripts(page, `/de/admin/subprocessors/${id}`);
			await choose(page, 'logo.png');
			await start();
			await expect(page.getByTestId('save-bar-changes')).toHaveText(
				'1 ungespeicherte Änderung: Logo'
			);
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect((await stored(fx, id)).logo).toBe('uploaded');
		} finally {
			await fx.close();
		}
	});

	test('a refused file takes back the one chosen before it', async ({ page }) => {
		const fx = openDb();
		try {
			await open(page, fx);
			await choose(page, 'logo.png');
			await expect(page.getByTestId('save-bar')).toBeVisible();
			await page
				.getByTestId('subprocessor-logo-file')
				.setInputFiles({ name: 'x.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') });
			await expect(page.getByTestId('subprocessor-logo-status')).toHaveText(
				'Nur PNG, WebP, ICO oder JPEG bis 512 KB.'
			);
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			await expect(page.getByTestId('subprocessor-logo-preview').locator('img')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});
});

test.describe('subprocessor create', () => {
	test('a subprocessor is created with its logo and lands in the editor', async ({ page }) => {
		const fx = openDb();
		try {
			const suffix = randomUUID().slice(0, 8);
			await signInAsAdmin(page);
			await lookupAnswers(page, { 'acme.example': 'logo' });
			await gotoAdmin(page, '/de/admin/subprocessors/new');

			await expect(page.getByTestId('subprocessor-name')).toBeFocused();
			await expect(page.getByTestId('save-bar')).toBeHidden();
			await page.keyboard.type(`Acme Cloud ${suffix}`);
			await expect(page.getByTestId('save-bar-save')).toHaveText('Anlegen');
			await page.getByTestId('subprocessor-purpose').fill('Rechenzentrum');
			await page.getByTestId('subprocessor-data-categories').fill('Alle Kundendaten');
			await page.getByTestId('subprocessor-legal-entity').fill('Acme GmbH');
			await page.getByTestId('subprocessor-domain').fill('acme.example');
			await page.getByTestId('subprocessor-domain').blur();
			await expect(page.getByTestId('subprocessor-logo-status')).toHaveText(
				'Von acme.example geholt. Wird beim Speichern übernommen.'
			);
			await page.getByTestId('subprocessor-country').selectOption({ label: '🇮🇪 Irland' });
			await page.getByTestId('subprocessor-region').fill('Dublin');
			await page.getByTestId('save-bar-save').click();

			await expect(page).toHaveURL(/\/admin\/subprocessors\/[0-9a-f-]{36}$/);
			const id = page.url().split('/').pop()!;
			fx.ids.push(id);
			await expect(page.getByTestId('subprocessor-name')).toHaveValue(`Acme Cloud ${suffix}`);
			await expect(page.getByTestId('translation-purpose-de')).toHaveValue('Rechenzentrum');
			await expect(page.getByTestId('subprocessor-country')).toHaveValue('IE');
			await expect(page.locator('input[name="slug"]')).toHaveValue(`acme-cloud-${suffix}`);
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');
			await expect(page.getByTestId('subprocessor-logo-status')).toHaveText(
				'Von der Website des Anbieters.'
			);
			expect(await row(fx.db, id)).toMatchObject({
				country: 'IE',
				domain: 'acme.example',
				logoSource: 'fetched'
			});
		} finally {
			await fx.close();
		}
	});

	test('a create without a country says so beside it', async ({ page }) => {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/subprocessors/new');
		await page.getByTestId('subprocessor-name').fill('Ohne Land');
		await page.getByTestId('subprocessor-legal-entity').fill('Ohne Land GmbH');
		await page.getByTestId('subprocessor-region').fill('EU');
		await page
			.getByTestId('subprocessor-country')
			.evaluate((field) => field.removeAttribute('required'));
		await submitAndWait(page, 'save-bar-save', '/admin/subprocessors/new');
		await expect(
			page.getByText('Wählen Sie das Land, in dem die Daten verarbeitet werden.')
		).toBeVisible();
		await expect(page).toHaveURL(/\/admin\/subprocessors\/new$/);
	});
});
