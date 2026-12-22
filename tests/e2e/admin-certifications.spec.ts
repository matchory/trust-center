import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	createCertification,
	setCertificationTranslation,
	updateCertification
} from '../../src/lib/server/content/certifications';
import { createDb } from '../../src/lib/server/db';
import { auditEvent, certification } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

/**
 * The certification editor and its create page. Each test seeds its own
 * certification through a connection of its own and removes it in `finally`;
 * the list, whose order is every certification's, is the serial spec's.
 */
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

			// The history's way to the whole record: the audit log, narrowed to this one.
			await page.getByTestId('history-all').click();
			await expect(page.getByTestId('audit-filter-subject')).toBeVisible();
			const actions = await page.getByTestId(/^audit-action-/).allTextContents();
			expect(actions.length).toBeGreaterThanOrEqual(2);
			for (const action of actions) expect(action).toContain('certification.');
		} finally {
			await fx.close();
		}
	});

	// The English scope is the second step; past the operation's bound it is
	// refused, and the issuer the first step already wrote must roll back with it.
	test('a refused save writes nothing', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/certifications/${id}`);

			await page.getByTestId('certification-issuer').fill('DEKRA');
			await page.getByTestId('locale-tab-en').click();
			// Past the field's own `maxlength`, as a client without it would send.
			await page
				.getByTestId('translation-scope-en')
				.evaluate((field) => field.removeAttribute('maxlength'));
			await page.getByTestId('translation-scope-en').fill('x'.repeat(20_001));
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('translation-too-long-en')).toBeVisible();

			// The form is still dirty, so leaving asks; the answer is to leave.
			page.once('dialog', (dialog) => dialog.accept());
			await page.reload();
			await expect(page.getByTestId('certification-issuer')).toHaveValue('');
			expect((await row(fx.db, id)).issuer).toBeNull();
		} finally {
			await fx.close();
		}
	});

	// The home page skips a certification with no scope in the reader's
	// language nor the default one, though it never prints the scope: the rail
	// and the chip say so rather than calling it "published".
	test('the rail says where it shows and what saving does', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, slug } = await seed(fx);
			await signInAsAdmin(page);
			const path = `/de/admin/certifications/${id}`;
			await gotoAdmin(page, path);

			// Before publishing, the rail says publishing alone would show nothing.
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

			// Typing the German scope is what puts it on the portal, and the save says so.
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

			// The link lands on the certification's row of the home page's panel.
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

	// The confirmation says what goes: from the portal, from the library's
	// answers, and that the certificate document stays.
	test('delete names what is lost, and lands on the list', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, framework } = await seed(fx);
			await updateCertification(fx.db, id, { published: true });
			await setCertificationTranslation(fx.db, id, 'de', { scope: 'Betrieb' });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/certifications/${id}`);

			let message = '';
			page.once('dialog', (dialog) => {
				message = dialog.message();
				void dialog.accept();
			});
			await page.getByTestId('delete').click();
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

test.describe('certification create', () => {
	test('a certification is created from the editor and lands in it', async ({ page }) => {
		const fx = openDb();
		try {
			const suffix = randomUUID().slice(0, 8);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/certifications/new');

			// The framework has focus on arrival and the bar waits for a change.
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
			// With its German scope, publishing would show it everywhere.
			await expect(page.getByTestId('publish-sentence')).toHaveText(
				'Nicht veröffentlicht. Nur hier in der Konsole sichtbar.'
			);

			// The editor was built in the browser, so its fields have no default
			// value of their own: a save resets the form, and then another form's
			// submit (publishing) reloads the page's data. Neither may empty a
			// field or put an older value back over the one just saved.
			await page.getByTestId('certification-issuer').fill('ENX Association');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toBeHidden();
			await expect(page.getByTestId('certification-issuer')).toHaveValue('ENX Association');
			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(page.getByTestId('editor-state')).not.toHaveText('Entwurf');
			await expect(page.getByTestId('certification-issuer')).toHaveValue('ENX Association');
			await expect(page.locator('input[name="slug"]')).toHaveValue(`tisax-${suffix}`);
			await expect(page.getByTestId('save-bar')).toBeHidden();
		} finally {
			await fx.close();
		}
	});
});
