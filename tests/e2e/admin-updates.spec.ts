import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { expect, test } from './fixtures';
import {
	createSubprocessor,
	deleteSubprocessor,
	updateSubprocessor
} from '../../src/lib/server/content/subprocessors';
import {
	createUpdate,
	setUpdateSubprocessors,
	setUpdateTranslation,
	updateUpdate
} from '../../src/lib/server/content/updates';
import { createDb } from '../../src/lib/server/db';
import { auditEvent, updatePost, updatePostSubprocessor } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

/**
 * The update editor, its create page and its list's filters. Each test seeds
 * its own update (and subprocessor) through a connection of its own and
 * removes them in `finally`; the list's empty state is `admin-00-empty`'s.
 */
function openDb() {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const ids: string[] = [];
	const subprocessors: string[] = [];
	return {
		db,
		ids,
		subprocessors,
		async close() {
			try {
				if (ids.length > 0) await db.delete(updatePost).where(inArray(updatePost.id, ids));
				for (const id of subprocessors) await deleteSubprocessor(db, id);
			} finally {
				await close();
			}
		}
	};
}

type Fixture = ReturnType<typeof openDb>;

async function seed({ db, ids }: Fixture, publishedAt: Date | null = null) {
	const suffix = randomUUID().slice(0, 8);
	const slug = `upd-${suffix}`;
	const id = await createUpdate(db, { slug, kind: 'advisory', publishedAt });
	await setUpdateTranslation(db, id, 'de', { title: `Hinweis ${suffix}`, body: 'Text' });
	ids.push(id);
	return { id, slug, suffix, title: `Hinweis ${suffix}` };
}

async function seedSubprocessor({ db, subprocessors }: Fixture, endedAt: Date | null = null) {
	const suffix = randomUUID().slice(0, 8);
	const id = await createSubprocessor(db, {
		slug: `sub-${suffix}`,
		name: `Vendor ${suffix}`,
		legalEntity: `Vendor ${suffix} GmbH`,
		country: 'DE',
		region: 'EU',
		hostingProvider: null,
		dpaUrl: null,
		startedAt: new Date('2026-01-01T00:00:00Z'),
		endedAt
	});
	await updateSubprocessor(db, id, { published: true });
	subprocessors.push(id);
	return { id, name: `Vendor ${suffix}` };
}

async function row(db: Fixture['db'], id: string) {
	const [found] = await db.select().from(updatePost).where(eq(updatePost.id, id));
	return found!;
}

async function links(db: Fixture['db'], id: string) {
	return db
		.select({
			id: updatePostSubprocessor.subprocessorId,
			direction: updatePostSubprocessor.direction
		})
		.from(updatePostSubprocessor)
		.where(eq(updatePostSubprocessor.postId, id));
}

test.describe('update editor', () => {
	test('one save writes the settings, the date as UTC, and both languages', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, suffix } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/updates/${id}`);

			await page.getByTestId('update-kind').selectOption('certification');
			// The field is labelled UTC and read back as UTC, whatever the
			// server's own zone is (`tests/unit/update-date.test.ts`).
			await page.getByTestId('update-published-at').fill('2026-06-01T09:00');
			await page.getByTestId('translation-title-de').fill(`Neu ${suffix}`);
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-title-en').fill(`New ${suffix}`);
			await page.getByTestId('translation-body-en').fill('Line one\nLine two');
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern, live im Portal');
			await submitAndWait(page, 'save-bar-save', '?/save');

			const saved = await row(fx.db, id);
			expect(saved.kind).toBe('certification');
			expect(saved.publishedAt?.toISOString()).toBe('2026-06-01T09:00:00.000Z');
			await gotoAdmin(page, `/de/admin/updates/${id}`);
			await expect(page.getByTestId('update-published-at')).toHaveValue('2026-06-01T09:00');
			await expect(page.getByTestId('translation-title-de')).toHaveValue(`Neu ${suffix}`);
			await expect(page.getByTestId('translation-body-en')).toHaveValue('Line one\nLine two');

			const events = await fx.db
				.select({ action: auditEvent.action })
				.from(auditEvent)
				.where(and(eq(auditEvent.subjectType, 'update_post'), eq(auditEvent.subjectId, id)));
			expect(events.map((event) => event.action).sort()).toEqual([
				'update.published',
				'update.translation.updated'
			]);
		} finally {
			await fx.close();
		}
	});

	// The field holds minutes; a post put out with seconds keeps them when a
	// save leaves the field as it was, so the save moves no date.
	test('a save that leaves the date alone keeps it to the millisecond', async ({ page }) => {
		const fx = openDb();
		try {
			const at = new Date('2026-05-01T08:30:15.500Z');
			const { id } = await seed(fx, at);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/updates/${id}`);
			await expect(page.getByTestId('update-published-at')).toHaveValue('2026-05-01T08:30');

			await page.getByTestId('update-kind').selectOption('document');
			await submitAndWait(page, 'save-bar-save', '?/save');
			const saved = await row(fx.db, id);
			expect(saved.kind).toBe('document');
			expect(saved.publishedAt?.toISOString()).toBe(at.toISOString());
		} finally {
			await fx.close();
		}
	});

	// The English body is missing, so the second step is refused; the kind the
	// first step already wrote must roll back with it.
	test('a refused save writes nothing', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/updates/${id}`);

			await page.getByTestId('update-kind').selectOption('document');
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-title-en').fill('Only a title');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('translation-error-body-en')).toBeVisible();

			page.once('dialog', (dialog) => dialog.accept());
			await page.reload();
			expect((await row(fx.db, id)).kind).toBe('advisory');
		} finally {
			await fx.close();
		}
	});

	test('the rail says what state it is in and what the button does', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, slug } = await seed(fx);
			await signInAsAdmin(page);
			const path = `/de/admin/updates/${id}`;
			await gotoAdmin(page, path);

			const sentence = page.getByTestId('publish-sentence');
			const toggle = page.getByTestId('publish-toggle');
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');
			await expect(sentence).toContainText('Entwurf. Nur hier in der Konsole sichtbar.');
			await expect(toggle).toHaveText('Jetzt veröffentlichen');
			await expect(page.getByRole('link', { name: 'Im Portal ansehen' })).toHaveCount(0);

			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht');
			// German is the default language, so every language lists it.
			await expect(sentence).toHaveText(
				/^Seit .+ UTC unter Neuigkeiten im Portal\. Was Sie speichern, erscheint dort innerhalb von 60 Sekunden\.$/
			);
			await expect(toggle).toHaveText('Zurückziehen');
			await expect(page.getByRole('link', { name: 'Im Portal ansehen' })).toHaveAttribute(
				'href',
				`/de/updates#update-${slug}`
			);
			expect((await row(fx.db, id)).publishedAt).not.toBeNull();
			await page.goto(`/de/updates#update-${slug}`);
			await expect(page.locator(`#update-${slug}`)).toBeVisible();

			// Scheduled: the chip and the sentence name the day, and the button
			// takes the date back rather than "withdrawing" what nobody saw.
			await updateUpdate(fx.db, id, { publishedAt: new Date('2099-03-01T10:00:00Z') });
			await gotoAdmin(page, path);
			await expect(page.getByTestId('editor-state')).toContainText('Geplant für');
			await expect(sentence).toContainText('Geplant für');
			await expect(sentence).toContainText('UTC');
			await expect(toggle).toHaveText('Planung aufheben');
			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');
			expect((await row(fx.db, id)).publishedAt).toBeNull();
		} finally {
			await fx.close();
		}
	});

	test('a live post no language lists is published, not shown', async ({ page }) => {
		const fx = openDb();
		try {
			const suffix = randomUUID().slice(0, 8);
			const id = await createUpdate(fx.db, {
				slug: `bare-${suffix}`,
				kind: 'advisory',
				publishedAt: new Date('2026-01-01T00:00:00Z')
			});
			fx.ids.push(id);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/updates/${id}`);
			await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht, nicht gezeigt');
			await expect(page.getByTestId('publish-sentence')).toHaveText(
				'Veröffentlicht, aber im Portal nicht gezeigt: Titel und Text fehlen in jeder Sprache, die das Portal anbietet. Mit beidem auf Deutsch erscheint er in jeder Sprache.'
			);
		} finally {
			await fx.close();
		}
	});

	test('publishing waits for unsaved changes, and leaving asks', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			const path = `/de/admin/updates/${id}`;
			await gotoAdmin(page, path);

			await page.getByTestId('translation-body-de').fill('Geändert');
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

	test('the preview shows the body as the portal prints it', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/updates/${id}`);

			await page.getByTestId('translation-body-de').fill('Erste Zeile\nZweite **Zeile**');
			const preview = page.getByTestId('update-preview-de');
			await preview.locator('summary').click();
			// Plain text, its line break kept and its asterisks printed as typed.
			await expect(preview.locator('article p.whitespace-pre-line')).toHaveText(
				'Erste Zeile\nZweite **Zeile**'
			);
		} finally {
			await fx.close();
		}
	});

	// Owner decision 2026-12-21: each post records what it announces, and the
	// subprocessor's notice warning reads exactly that.
	test('names a subprocessor with what it announces, which the notice warning reads', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx, new Date('2026-02-01T00:00:00Z'));
			const vendor = await seedSubprocessor(fx, new Date('2026-03-01T00:00:00Z'));
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/updates/${id}`);
			await expect(page.getByTestId('announces-none')).toBeVisible();

			await page.getByTestId('announces-add').click();
			await page.getByPlaceholder('Unterauftragsverarbeiter suchen').fill(vendor.name);
			await page.getByTestId(`announces-option-${vendor.id}`).click();
			// It has ended, so it is offered as a removal first.
			await expect(
				page.getByTestId(`announces-${vendor.id}-removed`).locator('input')
			).toBeChecked();
			await page.getByTestId(`announces-${vendor.id}-added`).click();
			await expect(page.getByTestId('save-bar-changes')).toContainText(
				'Angekündigte Unterauftragsverarbeiter'
			);
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await links(fx.db, id)).toEqual([{ id: vendor.id, direction: 'added' }]);

			// Announced as an addition only: its removal is the one unannounced.
			await gotoAdmin(page, `/de/admin/subprocessors/${vendor.id}`);
			await expect(page.getByTestId('subprocessor-notice')).toContainText(
				'Entfernung nicht angekündigt'
			);

			await gotoAdmin(page, `/de/admin/updates/${id}`);
			await page.getByTestId(`announces-${vendor.id}-removed`).click();
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await links(fx.db, id)).toEqual([{ id: vendor.id, direction: 'removed' }]);
			await gotoAdmin(page, `/de/admin/subprocessors/${vendor.id}`);
			await expect(page.getByTestId('subprocessor-notice')).toContainText(
				'Aufnahme nicht angekündigt'
			);

			// Taken off again, the post names nobody.
			await gotoAdmin(page, `/de/admin/updates/${id}`);
			await page.getByTestId(`announces-remove-${vendor.id}`).click();
			await expect(page.getByTestId('announces-none')).toBeVisible();
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await links(fx.db, id)).toEqual([]);
		} finally {
			await fx.close();
		}
	});

	test('delete names what is lost, and lands on the list', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, title } = await seed(fx, new Date('2026-01-01T00:00:00Z'));
			const vendor = await seedSubprocessor(fx);
			await setUpdateSubprocessors(fx.db, id, [{ id: vendor.id, direction: 'added' }]);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/updates/${id}`);

			let message = '';
			page.once('dialog', (dialog) => {
				message = dialog.message();
				void dialog.accept();
			});
			await page.getByTestId('delete').click();
			await expect(page).toHaveURL(/\/de\/admin\/updates$/);
			expect(message).toBe(
				`Beitrag „${title}“ löschen? Er verschwindet aus den Neuigkeiten im Portal; E-Mails, die schon verschickt sind, bleiben bei ihren Empfängern. Was er für Unterauftragsverarbeiter ankündigt, gilt danach als nicht angekündigt, wenn kein anderer Beitrag es ankündigt. Das lässt sich nicht rückgängig machen.`
			);
			expect(await fx.db.select().from(updatePost).where(eq(updatePost.id, id))).toEqual([]);
		} finally {
			await fx.close();
		}
	});
});

test.describe('update create', () => {
	test('an update is created from the editor as a draft and lands in it', async ({ page }) => {
		const fx = openDb();
		try {
			const suffix = randomUUID().slice(0, 8);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/updates/new');

			await expect(page.getByTestId('update-title')).toBeFocused();
			await expect(page.getByTestId('save-bar')).toBeHidden();
			await page.keyboard.type(`Wartung ${suffix}`);
			await expect(page.getByTestId('save-bar-save')).toHaveText('Anlegen');
			await page.getByTestId('update-body').fill('Am Samstag.');
			await page.getByTestId('update-kind').selectOption('document');
			await page.getByTestId('save-bar-save').click();

			await expect(page).toHaveURL(/\/admin\/updates\/[0-9a-f-]{36}$/);
			fx.ids.push(page.url().split('/').pop()!);
			await expect(page.getByTestId('translation-title-de')).toHaveValue(`Wartung ${suffix}`);
			await expect(page.getByTestId('update-kind')).toHaveValue('document');
			await expect(page.locator('input[name="slug"]')).toHaveValue(`wartung-${suffix}`);
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');
		} finally {
			await fx.close();
		}
	});
});

test.describe('update list', () => {
	test('filters by state and by kind, and names what each post announces', async ({ page }) => {
		const fx = openDb();
		try {
			const live = await seed(fx, new Date('2026-01-01T00:00:00Z'));
			const draft = await seed(fx);
			const vendor = await seedSubprocessor(fx);
			await setUpdateSubprocessors(fx.db, live.id, [{ id: vendor.id, direction: 'removed' }]);
			await updateUpdate(fx.db, draft.id, { kind: 'document' });
			await signInAsAdmin(page);

			await gotoAdmin(page, '/de/admin/updates?segment=published');
			await expect(page.getByTestId(`updates-${live.id}`)).toBeVisible();
			await expect(page.getByTestId(`updates-${live.id}`)).toContainText(
				`Entfernung: ${vendor.name}`
			);
			await expect(page.getByTestId(`updates-${draft.id}`)).toHaveCount(0);

			await page.getByTestId('updates-segment-draft').click();
			await expect(page.getByTestId(`updates-${draft.id}`)).toBeVisible();
			await expect(page.getByTestId(`updates-${draft.id}`)).toContainText('Entwurf');

			// The kind filter keeps the state's choice.
			await page.getByTestId('updates-kind-advisory').click();
			await expect(page).toHaveURL(/segment=draft&kind=advisory/);
			await expect(page.getByTestId(`updates-${draft.id}`)).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});
});
