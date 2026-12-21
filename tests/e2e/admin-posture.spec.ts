import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	createPosture,
	setPostureTranslation,
	updatePosture
} from '../../src/lib/server/content/posture';
import { createDb } from '../../src/lib/server/db';
import { auditEvent, postureStatement } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

/**
 * The posture statement editor and its create page. Each test seeds its own
 * statement through a connection of its own and removes it in `finally`; the
 * list, whose sections are every statement's, is the serial spec's. One test
 * here publishes one statement at a time, well inside the home page's six.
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
				if (ids.length > 0) {
					await db.delete(postureStatement).where(inArray(postureStatement.id, ids));
				}
			} finally {
				await close();
			}
		}
	};
}

type Fixture = ReturnType<typeof openDb>;

async function seed({ db, ids }: Fixture, german = true) {
	const suffix = randomUUID().slice(0, 8);
	const label = `Hosting ${suffix}`;
	const slug = `posture-${suffix}`;
	const id = await createPosture(db, { slug });
	ids.push(id);
	if (german) await setPostureTranslation(db, id, 'de', { label, statement: 'Nur in der EU.' });
	return { id, slug, label, suffix };
}

async function row(db: Fixture['db'], id: string) {
	const [found] = await db.select().from(postureStatement).where(eq(postureStatement.id, id));
	return found!;
}

test.describe('posture editor', () => {
	test('one save writes the settings and both languages', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, suffix } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/posture/${id}`);

			await page.getByTestId('translation-label-de').fill(`Betrieb ${suffix}`);
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-label-en').fill(`Operations ${suffix}`);
			await page.getByTestId('translation-statement-en').fill('EU only.');
			await page.getByTestId('posture-status-on_request').click();
			await page.getByTestId('posture-link-kind-url').click();
			await page.getByTestId('posture-link-url').fill('https://status.example.com');
			await expect(page.getByTestId('save-bar-changes')).toContainText('6 ungespeicherte');
			await submitAndWait(page, 'save-bar-save', '?/save');

			await gotoAdmin(page, `/de/admin/posture/${id}`);
			await expect(page.getByTestId('translation-label-de')).toHaveValue(`Betrieb ${suffix}`);
			await expect(page.getByTestId('translation-statement-en')).toHaveValue('EU only.');
			await expect(page.getByTestId('posture-link-url')).toHaveValue('https://status.example.com');
			await expect(page.locator('input[name="status"][value="on_request"]')).toBeChecked();
			// Only the target the kind names is shown.
			await expect(page.getByTestId('posture-link-section')).toBeHidden();

			const events = await fx.db
				.select({ action: auditEvent.action })
				.from(auditEvent)
				.where(and(eq(auditEvent.subjectType, 'posture_statement'), eq(auditEvent.subjectId, id)));
			expect(events.map((event) => event.action).sort()).toEqual([
				'posture.translation.updated',
				'posture.updated'
			]);

			// The history's way to the whole record: the audit log, narrowed to this one.
			await page.getByTestId('history-all').click();
			await expect(page.getByTestId('audit-filter-subject')).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	// The English text is the second step; a label without its statement is
	// refused, and the marker the first step already wrote rolls back with it.
	test('a refused save writes nothing', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/posture/${id}`);

			await page.getByTestId('posture-status-current').click();
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-label-en').fill('Hosting');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByText('Fehlt oder ist ungültig.')).toBeVisible();

			page.once('dialog', (dialog) => dialog.accept());
			await page.reload();
			await expect(page.locator('input[name="status"][value="none"]')).toBeChecked();
			expect((await row(fx.db, id)).status).toBe('none');
		} finally {
			await fx.close();
		}
	});

	// Published means shown: the rail says where the statement shows, and what
	// publishing would show, by language.
	test('the rail says where it shows and what saving does', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, slug } = await seed(fx, false);
			await signInAsAdmin(page);
			const path = `/de/admin/posture/${id}`;
			await gotoAdmin(page, path);

			const sentence = page.getByTestId('publish-sentence');
			await expect(sentence).toHaveText(
				'Nicht veröffentlicht. Auch veröffentlicht zeigt die Startseite sie erst mit Text; mit Text auf Deutsch erscheint sie in jeder Sprache.'
			);
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');

			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(sentence).toHaveText(
				'Veröffentlicht, aber auf der Startseite nicht gezeigt, weil der Text fehlt; sie belegt dort keinen Platz. Mit Text auf Deutsch erscheint sie in jeder Sprache.'
			);
			await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht, nicht gezeigt');
			await expect(page.getByRole('link', { name: 'Im Portal ansehen' })).toHaveCount(0);

			// Typing the German text is what puts it on the home page, and the save says so.
			await page.getByTestId('translation-label-de').fill('Hosting');
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern');
			await page.getByTestId('translation-statement-de').fill('Nur in der EU.');
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern, live im Portal');
			await page.getByTestId('save-bar-discard').click();
			await expect(page.getByTestId('save-bar')).toBeHidden();

			await setPostureTranslation(fx.db, id, 'en', { label: 'Hosting', statement: 'EU only.' });
			await gotoAdmin(page, path);
			await expect(sentence).toHaveText(
				'Veröffentlicht, aber auf der Startseite nur auf Englisch gezeigt. Mit Text auf Deutsch erscheint sie in jeder Sprache.'
			);
			await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht');

			await setPostureTranslation(fx.db, id, 'de', { label: 'Hosting', statement: 'Nur EU.' });
			await gotoAdmin(page, path);
			await expect(sentence).toHaveText(
				'Auf der Startseite des Portals. Was Sie speichern, erscheint dort innerhalb von 60 Sekunden. Die Reihenfolge legen Sie in der Liste fest.'
			);
			await expect(page.getByRole('link', { name: 'Im Portal ansehen' })).toHaveAttribute(
				'href',
				`/de#posture-${slug}`
			);

			// The link lands on the statement's row of the home page's panel.
			await page.goto(`/de#posture-${slug}`);
			await expect(page.locator(`#posture-${slug}`)).toBeVisible();

			// Withdrawing it says beforehand where it will go once published again.
			await gotoAdmin(page, path);
			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(sentence).toHaveText(
				'Nicht veröffentlicht. Veröffentlicht steht sie auf der Startseite als letzte Aussage.'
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
			const path = `/de/admin/posture/${id}`;
			await gotoAdmin(page, path);
			const documents = page
				.getByRole('navigation', { name: 'Verwaltung' })
				.getByRole('link', { name: 'Dokumente', exact: true });

			await page.getByTestId('translation-label-de').fill('Betrieb');
			await expect(page.getByTestId('publish-toggle')).toBeDisabled();

			let asked = 0;
			page.once('dialog', (dialog) => {
				asked++;
				void dialog.dismiss();
			});
			await documents.click();
			await expect.poll(() => asked).toBe(1);
			await expect(page).toHaveURL(new RegExp(`${path}$`));
		} finally {
			await fx.close();
		}
	});

	test('the address is folded away and warns once published', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await updatePosture(fx.db, id, { published: true, last: true });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/posture/${id}`);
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
			const { id, label } = await seed(fx);
			await updatePosture(fx.db, id, { published: true, last: true });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/posture/${id}`);

			let message = '';
			page.once('dialog', (dialog) => {
				message = dialog.message();
				void dialog.accept();
			});
			await page.getByTestId('delete').click();
			await expect(page).toHaveURL(/\/de\/admin\/posture$/);
			expect(message).toBe(
				`Aussage „${label}“ mit allen Übersetzungen löschen? Sie verschwindet von der Startseite des Portals. Das lässt sich nicht rückgängig machen.`
			);
			expect(
				await fx.db.select().from(postureStatement).where(eq(postureStatement.id, id))
			).toEqual([]);
		} finally {
			await fx.close();
		}
	});
});

test.describe('posture create', () => {
	test('a statement is created from the editor and lands in it', async ({ page }) => {
		const fx = openDb();
		try {
			const suffix = randomUUID().slice(0, 8);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/posture/new');

			// The label has focus on arrival and the bar waits for a change.
			await expect(page.getByTestId('posture-label')).toBeFocused();
			await expect(page.getByTestId('save-bar')).toBeHidden();
			await page.keyboard.type(`Verschlüsselung ${suffix}`);
			await expect(page.getByTestId('save-bar-save')).toHaveText('Anlegen');
			await page.getByTestId('posture-statement').fill('Alle Daten verschlüsselt.');
			await page.getByTestId('save-bar-save').click();

			await expect(page).toHaveURL(/\/admin\/posture\/[0-9a-f-]{36}$/);
			fx.ids.push(page.url().split('/').pop()!);
			await expect(page.getByTestId('translation-label-de')).toHaveValue(
				`Verschlüsselung ${suffix}`
			);
			await expect(page.getByTestId('translation-statement-de')).toHaveValue(
				'Alle Daten verschlüsselt.'
			);
			await expect(page.locator('input[name="slug"]')).toHaveValue(`verschlusselung-${suffix}`);
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');
		} finally {
			await fx.close();
		}
	});

	test('a label without its statement is refused beside the statement', async ({ page }) => {
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/posture/new');
		await page.getByTestId('posture-label').fill('Hosting');
		// The browser's own check would stop the post first; this is the server's.
		await page
			.getByTestId('posture-statement')
			.evaluate((element) => element.removeAttribute('required'));
		await submitAndWait(page, 'save-bar-save', '/admin/posture/new');
		await expect(page.getByText('Fehlt oder ist ungültig.')).toBeVisible();
		await expect(page).toHaveURL(/\/admin\/posture\/new/);
	});
});
