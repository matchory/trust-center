import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import {
	createCertification,
	getCertificationForAdmin,
	setCertificationTranslation,
	updateCertification
} from '../../src/lib/server/content/certifications';
import { createDb } from '../../src/lib/server/db';
import { auditEvent, certification } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait, openConfirm } from '../helpers/admin';
import { editDuringSave, formValues, saveKeepingForm } from '../helpers/editor';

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
				if (ids.length > 0) await db.delete(certification).where(inArray(certification.id, ids));
			} finally {
				await close();
			}
		}
	};
}

type Fixture = ReturnType<typeof openDb>;

async function seed({ db, ids }: Fixture) {
	const suffix = randomUUID().slice(0, 8);
	const framework = `ISO 27001 ${suffix}`;
	const slug = `cert-${suffix}`;
	const id = await createCertification(db, {
		slug,
		framework,
		issuer: null,
		validFrom: null,
		validUntil: null,
		certificateDocumentId: null
	});
	ids.push(id);
	return { id, slug, framework, suffix };
}

async function row(db: Fixture['db'], id: string) {
	const [found] = await db.select().from(certification).where(eq(certification.id, id));
	return found!;
}

test.describe('certification editor', () => {
	test('one save writes the details and both languages', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, suffix } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/certifications/${id}`);

			await page.getByTestId('certification-framework').fill(`SOC 2 ${suffix}`);
			await page.getByTestId('certification-issuer').fill('TÜV Süd');
			await page.getByTestId('certification-valid-until').fill('2028-03-31');
			await page.getByTestId('translation-scope-de').fill(`Betrieb ${suffix}`);
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-scope-en').fill(`Operations ${suffix}`);
			await expect(page.getByTestId('save-bar-changes')).toContainText('5 ungespeicherte');
			await submitAndWait(page, 'save-bar-save', '?/save');

			await gotoAdmin(page, `/de/admin/certifications/${id}`);
			await expect(page.getByTestId('certification-framework')).toHaveValue(`SOC 2 ${suffix}`);
			await expect(page.getByTestId('certification-issuer')).toHaveValue('TÜV Süd');
			await expect(page.getByTestId('certification-valid-until')).toHaveValue('2028-03-31');
			await expect(page.getByTestId('translation-scope-de')).toHaveValue(`Betrieb ${suffix}`);
			await expect(page.getByTestId('translation-scope-en')).toHaveValue(`Operations ${suffix}`);

			const events = await fx.db
				.select({ action: auditEvent.action })
				.from(auditEvent)
				.where(and(eq(auditEvent.subjectType, 'certification'), eq(auditEvent.subjectId, id)));
			expect(events.map((event) => event.action).sort()).toEqual([
				'certification.translation.updated',
				'certification.updated'
			]);

			await page.getByTestId('history-all').click();
			await expect(page.getByTestId('audit-filter-subject')).toBeVisible();
			const actions = await page.getByTestId(/^audit-action-/).allTextContents();
			expect(actions.length).toBeGreaterThanOrEqual(2);
			for (const action of actions) expect(action).toContain('certification.');
		} finally {
			await fx.close();
		}
	});

	test('a refused save writes nothing', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/certifications/${id}`);

			await page.getByTestId('certification-issuer').fill('DEKRA');
			await page.getByTestId('locale-tab-en').click();
			await page
				.getByTestId('translation-scope-en')
				.evaluate((field) => field.removeAttribute('maxlength'));
			await page.getByTestId('translation-scope-en').fill('x'.repeat(20_001));
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('translation-too-long-en')).toBeVisible();

			page.once('dialog', (dialog) => dialog.accept());
			await page.reload();
			await expect(page.getByTestId('certification-issuer')).toHaveValue('');
			expect((await row(fx.db, id)).issuer).toBeNull();
		} finally {
			await fx.close();
		}
	});

	test('the rail says where it shows and what saving does', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, slug } = await seed(fx);
			await signInAsAdmin(page);
			const path = `/de/admin/certifications/${id}`;
			await gotoAdmin(page, path);

			const sentence = page.getByTestId('publish-sentence');
			await expect(sentence).toHaveText(
				'Nicht veröffentlicht. Auch veröffentlicht zeigt das Portal sie erst mit einem Umfang; mit einem Umfang auf Deutsch erscheint sie in jeder Sprache.'
			);
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');

			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(sentence).toHaveText(
				'Veröffentlicht, aber im Portal nicht gezeigt, weil der Umfang fehlt. Mit einem Umfang auf Deutsch erscheint sie in jeder Sprache.'
			);
			await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht, nicht gezeigt');
			await expect(page.getByRole('link', { name: 'Im Portal ansehen' })).toHaveCount(0);

			await page.getByTestId('translation-scope-de').fill('Betrieb');
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern, live im Portal');
			await page.getByTestId('save-bar-discard').click();
			await expect(page.getByTestId('save-bar')).toBeHidden();

			await setCertificationTranslation(fx.db, id, 'en', { scope: 'Operations' });
			await gotoAdmin(page, path);
			await expect(sentence).toHaveText(
				'Veröffentlicht, aber im Portal nur auf Englisch gezeigt. Mit einem Umfang auf Deutsch erscheint sie in jeder Sprache.'
			);
			await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht');

			await setCertificationTranslation(fx.db, id, 'de', { scope: 'Betrieb' });
			await gotoAdmin(page, path);
			await expect(sentence).toHaveText(
				'Auf der Startseite des Portals sichtbar. Was Sie speichern, erscheint dort innerhalb von 60 Sekunden.'
			);
			await expect(page.getByRole('link', { name: 'Im Portal ansehen' })).toHaveAttribute(
				'href',
				`/de#certification-${slug}`
			);

			await page.goto(`/de#certification-${slug}`);
			await expect(page.locator(`#certification-${slug}`)).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('publishing waits for unsaved changes', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/certifications/${id}`);

			await page.getByTestId('certification-issuer').fill('DEKRA');
			await expect(page.getByTestId('publish-toggle')).toBeDisabled();
			await expect(
				page.getByText('Speichern oder verwerfen Sie zuerst Ihre Änderungen.')
			).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('leaving with unsaved changes asks', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			const path = `/de/admin/certifications/${id}`;
			await gotoAdmin(page, path);
			const documents = page
				.getByRole('navigation', { name: 'Verwaltung' })
				.getByRole('link', { name: 'Dokumente', exact: true });

			await page.getByTestId('certification-issuer').fill('DEKRA');
			let asked = 0;
			page.once('dialog', (dialog) => {
				asked++;
				void dialog.dismiss();
			});
			await documents.click();
			await expect.poll(() => asked).toBe(1);
			await expect(page).toHaveURL(new RegExp(`${path}$`));

			await submitAndWait(page, 'save-bar-save', '?/save');
			page.on('dialog', (dialog) => {
				asked++;
				void dialog.dismiss();
			});
			await documents.click();
			await expect(page).toHaveURL(/\/de\/admin\/documents$/);
			expect(asked).toBe(1);
		} finally {
			await fx.close();
		}
	});

	test('a published one near its end is listed with its owner until it is renewed', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { id, framework } = await seed(fx);
			await updateCertification(fx.db, id, {
				published: true,
				validUntil: new Date(Date.now() + 20 * 86_400_000)
			});
			await signInAsAdmin(page);
			await gotoAdmin(page, `/en/admin/certifications/${id}`);
			await page.getByTestId('certification-owner').selectOption({ index: 1 });
			await submitAndWait(page, 'save-bar-save', '?/save');
			const { ownerStaffId } = await row(fx.db, id);
			expect(ownerStaffId).not.toBeNull();
			await expect(page.getByTestId('certification-owner')).toHaveValue(ownerStaffId!);

			await gotoAdmin(page, '/en/admin/attention');
			const entry = page.getByTestId(`attention-expiring-${id}`);
			await expect(entry).toContainText('Expiring soon');
			await expect(entry).not.toContainText('Nobody');
			await entry.getByRole('link', { name: framework }).click();
			await page.getByTestId('certification-valid-until').fill('2099-01-01');
			await submitAndWait(page, 'save-bar-save', '?/save');

			await gotoAdmin(page, '/en/admin/attention');
			await expect(page.getByRole('heading', { level: 1 })).toHaveText('Needs attention');
			await expect(entry).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	test('the address is folded away and warns once published', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await updateCertification(fx.db, id, { published: true });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/certifications/${id}`);
			const slug = page.locator('input[name="slug"]');
			await expect(slug).toBeHidden();
			await page.getByTestId('address-edit').click();
			await expect(slug).toBeVisible();
			await expect(
				page.getByText('Wenn Sie sie ändern, funktionieren Links mit der alten Adresse nicht mehr.')
			).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('delete names what is lost, and lands on the list', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, framework } = await seed(fx);
			await updateCertification(fx.db, id, { published: true });
			await setCertificationTranslation(fx.db, id, 'de', { scope: 'Betrieb' });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/certifications/${id}`);

			const message = await openConfirm(page, 'delete');
			await page.getByTestId('delete-confirm').click();
			await expect(page).toHaveURL(/\/de\/admin\/certifications$/);
			expect(message).toBe(
				`Zertifizierung „${framework}“ löschen? Sie verschwindet von der Startseite des Portals, und Antworten in der Bibliothek, die auf sie verweisen, verlieren diesen Verweis; das Zertifikatsdokument bleibt erhalten. Das lässt sich nicht rückgängig machen.`
			);
			expect(await fx.db.select().from(certification).where(eq(certification.id, id))).toEqual([]);
		} finally {
			await fx.close();
		}
	});
});

test.describe('certification saves', () => {
	async function open(page: Page, fx: Fixture) {
		const { id, suffix } = await seed(fx);
		await updateCertification(fx.db, id, {
			issuer: 'TÜV Süd',
			validFrom: new Date('2026-01-01'),
			validUntil: new Date('2028-12-31'),
			published: true
		});
		for (const locale of ['de', 'en']) {
			await setCertificationTranslation(fx.db, id, locale, { scope: `Umfang ${locale}` });
		}
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/certifications');
		await page.getByTestId(`certification-${id}`).getByRole('link').click();
		await expect(page.getByTestId('translation-scope-de')).toHaveValue('Umfang de');
		return { id, suffix };
	}

	async function stored(fx: Fixture, id: string) {
		const item = await getCertificationForAdmin(fx.db, id);
		return {
			framework: item!.framework,
			issuer: item!.issuer,
			validUntil: item!.validUntil?.toISOString().slice(0, 10),
			published: item!.published,
			scopes: Object.fromEntries(item!.translations.map((row) => [row.locale, row.scope]))
		};
	}

	test('saves one after the other keep every field', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, suffix } = await open(page, fx);
			await page.getByTestId('certification-framework').fill(`SOC 2 ${suffix}`);
			await saveKeepingForm(page);
			await page.getByTestId('translation-scope-de').fill('Betrieb');
			await saveKeepingForm(page);
			await page.getByTestId('certification-valid-until').fill('2029-06-30');
			await saveKeepingForm(page);

			expect(await stored(fx, id)).toEqual({
				framework: `SOC 2 ${suffix}`,
				issuer: 'TÜV Süd',
				validUntil: '2029-06-30',
				published: true,
				scopes: { de: 'Betrieb', en: 'Umfang en' }
			});

			const before = await formValues(page);
			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			expect(await formValues(page)).toEqual(before);
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	test('what is edited while a save runs stays, and is not taken for saved', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, suffix } = await open(page, fx);
			const framework = page.getByTestId('certification-framework');
			await framework.fill(`Eins ${suffix}`);
			await editDuringSave(page, () => framework.fill(`Zwei ${suffix}`), 'Rahmenwerk');
			await editDuringSave(
				page,
				() => page.getByTestId('translation-scope-de').fill('Betrieb'),
				'Umfang (Deutsch)'
			);
			await editDuringSave(
				page,
				() => page.getByTestId('certification-issuer').fill('DEKRA'),
				'Zertifizierungsstelle'
			);
			await saveKeepingForm(page);

			expect(await stored(fx, id)).toMatchObject({
				framework: `Zwei ${suffix}`,
				issuer: 'DEKRA',
				scopes: { de: 'Betrieb', en: 'Umfang en' }
			});
		} finally {
			await fx.close();
		}
	});
});

test.describe('certification create', () => {
	test('a certification is created from the editor and lands in it', async ({ page }) => {
		const fx = openDb();
		try {
			const suffix = randomUUID().slice(0, 8);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/certifications/new');

			await expect(page.getByTestId('certification-framework')).toBeFocused();
			await expect(page.getByTestId('save-bar')).toBeHidden();
			await page.keyboard.type(`TISAX ${suffix}`);
			await expect(page.getByTestId('save-bar-save')).toHaveText('Anlegen');
			await page.getByTestId('certification-scope').fill(`Standort ${suffix}`);
			await page.getByTestId('certification-issuer').fill('ENX');
			await page.getByTestId('save-bar-save').click();

			await expect(page).toHaveURL(/\/admin\/certifications\/[0-9a-f-]{36}$/);
			fx.ids.push(page.url().split('/').pop()!);
			await expect(page.getByTestId('certification-framework')).toHaveValue(`TISAX ${suffix}`);
			await expect(page.getByTestId('translation-scope-de')).toHaveValue(`Standort ${suffix}`);
			await expect(page.getByTestId('certification-issuer')).toHaveValue('ENX');
			await expect(page.locator('input[name="slug"]')).toHaveValue(`tisax-${suffix}`);
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');
			await expect(page.getByTestId('publish-sentence')).toHaveText(
				'Nicht veröffentlicht. Nur hier in der Konsole sichtbar.'
			);
		} finally {
			await fx.close();
		}
	});
});
