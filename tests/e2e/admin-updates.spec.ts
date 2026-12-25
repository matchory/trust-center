import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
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
import {
	auditEvent,
	updatePost,
	updatePostSubprocessor,
	updatePostTranslation
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait, openConfirm } from '../helpers/admin';
import { editDuringSave, saveKeepingForm } from '../helpers/editor';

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

test('Back returns to the list as it was searched and sorted', async ({ page }) => {
	const h = openDb();
	try {
		const suffix = randomUUID().slice(0, 8);
		for (const word of ['Alpha', 'Omega']) {
			const id = await createUpdate(h.db, {
				slug: `${word.toLowerCase()}-${suffix}`,
				kind: 'advisory',
				publishedAt: null
			});
			h.ids.push(id);
			await setUpdateTranslation(h.db, id, 'de', { title: `${word} ${suffix}`, body: 'Text' });
		}
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/updates');
		const search = page.getByTestId('updates-search');
		const rows = page.locator('tbody tr');
		await search.fill(suffix);
		await page.getByTestId('updates-sort-title').click();
		await page.getByTestId('updates-sort-title').click();
		await expect(rows).toHaveCount(2);
		await expect(rows.first()).toContainText('Omega');

		await rows
			.last()
			.getByRole('link', { name: `Alpha ${suffix}` })
			.click();
		await expect(page).toHaveURL(new RegExp(`/updates/${h.ids[0]}$`));
		await page.goBack();

		await expect(search).toHaveValue(suffix);
		await expect(rows).toHaveCount(2);
		await expect(rows.first()).toContainText('Omega');
	} finally {
		await h.close();
	}
});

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

async function texts(db: Fixture['db'], id: string) {
	const rows = await db
		.select()
		.from(updatePostTranslation)
		.where(eq(updatePostTranslation.postId, id));
	return Object.fromEntries(rows.map((text) => [text.locale, [text.title, text.body]]));
}

test.describe('update editor', () => {
	test('one save writes the settings, the date as UTC, and both languages', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, suffix } = await seed(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/updates/${id}`);

			await page.getByTestId('update-kind').selectOption('certification');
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

	test('a save that takes a live update off the portal asks first', async ({ page }) => {
		const fx = openDb();
		try {
			const at = new Date('2026-05-01T08:30:15.500Z');
			const { id } = await seed(fx, at);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/updates/${id}`);
			const date = page.getByTestId('update-published-at');
			const questions: string[] = [];
			let answer = false;
			page.on('dialog', (dialog) => {
				questions.push(dialog.message());
				void (answer ? dialog.accept() : dialog.dismiss());
			});

			await date.fill('2099-01-01T09:00');
			await page.getByTestId('save-bar-save').click();
			await expect.poll(() => questions.length).toBe(1);
			expect(questions[0]).toContain('verschwindet bis zu seinem neuen Datum');
			await date.fill('');
			await page.getByTestId('save-bar-save').click();
			await expect.poll(() => questions.length).toBe(2);
			expect(questions[1]).toContain('verliert sein Datum');
			expect((await row(fx.db, id)).publishedAt?.toISOString()).toBe(at.toISOString());
			await expect(page.getByTestId('save-bar')).toBeVisible();

			answer = true;
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect((await row(fx.db, id)).publishedAt).toBeNull();
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');

			await date.fill('2026-05-02T09:00');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await date.fill('2026-05-03T09:00');
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(questions).toHaveLength(3);
		} finally {
			await fx.close();
		}
	});

	/** Dated, in both languages, announcing one removal, and opened from the list by its link. */
	async function openFull(page: Page, fx: Fixture) {
		const { id, suffix, title } = await seed(fx, new Date('2026-05-01T08:30:15.500Z'));
		await setUpdateTranslation(fx.db, id, 'en', { title: `Notice ${suffix}`, body: 'English' });
		const removed = await seedSubprocessor(fx);
		const other = await seedSubprocessor(fx);
		await setUpdateSubprocessors(fx.db, id, [{ id: removed.id, direction: 'removed' }]);
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/updates');
		await page.getByTestId(`updates-${id}`).getByRole('link').click();
		await expect(page.getByTestId('translation-title-de')).toHaveValue(title);
		return { id, suffix, title, removed, other };
	}

	test('saves one after the other keep every field and what is announced', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, title, removed, other } = await openFull(page, fx);
			const announced = page.getByTestId(`announces-${removed.id}-removed`).locator('input');

			for (const kind of ['document', 'certification', 'advisory']) {
				await page.getByTestId('update-kind').selectOption(kind);
				await saveKeepingForm(page);
				await expect(announced).toBeChecked();
				expect(await links(fx.db, id)).toEqual([{ id: removed.id, direction: 'removed' }]);
			}
			await page.getByTestId('announces-add').click();
			await page.getByTestId(`announces-option-${other.id}`).click();
			await saveKeepingForm(page);
			await page.getByTestId('translation-body-de').fill('Neuer Text');
			await saveKeepingForm(page);
			await page.getByTestId('update-published-at').fill('2026-05-02T09:00');
			await saveKeepingForm(page);

			expect((await links(fx.db, id)).sort((a) => (a.id === removed.id ? -1 : 1))).toEqual([
				{ id: removed.id, direction: 'removed' },
				{ id: other.id, direction: 'added' }
			]);
			expect(await texts(fx.db, id)).toEqual({
				de: [title, 'Neuer Text'],
				en: [title.replace('Hinweis', 'Notice'), 'English']
			});
			expect((await row(fx.db, id)).publishedAt?.toISOString()).toBe('2026-05-02T09:00:00.000Z');
		} finally {
			await fx.close();
		}
	});

	test('what is edited while a save runs stays, and is not taken for saved', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, suffix, removed, other } = await openFull(page, fx);
			const title = page.getByTestId('translation-title-de');
			const label = 'Angekündigte Unterauftragsverarbeiter';

			await title.fill(`Eins ${suffix}`);
			await editDuringSave(
				page,
				() => page.getByTestId('translation-body-de').fill('Zwei'),
				'Text (Deutsch)'
			);
			await editDuringSave(page, () => title.fill(`Drei ${suffix}`), 'Titel (Deutsch)');
			await editDuringSave(
				page,
				() => page.getByTestId(`announces-${removed.id}-added`).click(),
				label
			);
			expect(await links(fx.db, id)).toEqual([{ id: removed.id, direction: 'removed' }]);
			await editDuringSave(
				page,
				() => page.getByTestId(`announces-${removed.id}-removed`).click(),
				label
			);
			expect(await links(fx.db, id)).toEqual([{ id: removed.id, direction: 'added' }]);
			await editDuringSave(
				page,
				async () => {
					await page.getByTestId('announces-add').click();
					await page.getByTestId(`announces-option-${other.id}`).click();
				},
				label
			);
			expect(await links(fx.db, id)).toEqual([{ id: removed.id, direction: 'removed' }]);
			await editDuringSave(
				page,
				() => page.getByTestId(`announces-remove-${other.id}`).click(),
				label
			);
			expect(await links(fx.db, id)).toHaveLength(2);
			await saveKeepingForm(page);

			expect(await links(fx.db, id)).toEqual([{ id: removed.id, direction: 'removed' }]);
			expect((await texts(fx.db, id)).de).toEqual([`Drei ${suffix}`, 'Zwei']);
		} finally {
			await fx.close();
		}
	});

	test('Enter in the subprocessor search saves nothing', async ({ page }) => {
		const fx = openDb();
		try {
			const { id, title, other } = await openFull(page, fx);
			await page.getByTestId('translation-body-de').fill('Halb fertig');
			await page.getByTestId('announces-add').click();
			await page.getByPlaceholder('Unterauftragsverarbeiter suchen').fill(other.name);
			await page.keyboard.press('Enter');
			await expect(page.getByTestId(`announces-option-${other.id}`)).toBeVisible();
			await expect(page.getByTestId('save-bar-save')).toBeEnabled();
			expect((await texts(fx.db, id)).de).toEqual([title, 'Text']);
		} finally {
			await fx.close();
		}
	});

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
			await expect(sentence).toHaveText(
				/^Seit .+ UTC unter Neuigkeiten im Portal\. Was Sie speichern, erscheint dort innerhalb von 60 Sekunden\.$/
			);
			await expect(toggle).toHaveText('Zurückziehen');
			await expect(page.getByRole('link', { name: 'Im Portal ansehen' })).toHaveAttribute(
				'href',
				`/de/updates#update-${slug}`
			);
			expect((await row(fx.db, id)).publishedAt).not.toBeNull();
			await expect(page.getByTestId('update-mail-again')).toBeVisible();

			// The date the button set is saved: only what is typed afterwards is a change.
			await page.getByTestId('translation-title-de').fill('Danach');
			await expect(page.getByTestId('save-bar-changes')).toHaveText(/^1 [^:]+: Titel \(Deutsch\)$/);
			page.once('dialog', (dialog) => void dialog.accept());
			await page.goto(`/de/updates#update-${slug}`);
			await expect(page.locator(`#update-${slug}`)).toBeVisible();

			await gotoAdmin(page, path);
			const question = await openConfirm(page, 'publish-toggle');
			expect(question).toContain('verliert sein Datum');
			expect(question).toContain('kann noch eine bekommen');
			expect((await row(fx.db, id)).publishedAt).not.toBeNull();
			await submitAndWait(page, 'publish-toggle-confirm', '?/setPublished');
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');
			expect((await row(fx.db, id)).publishedAt).toBeNull();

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
			await expect(preview.locator('article p.whitespace-pre-line')).toHaveText(
				'Erste Zeile\nZweite **Zeile**'
			);
		} finally {
			await fx.close();
		}
	});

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
			await expect(
				page.getByTestId(`announces-${vendor.id}-removed`).locator('input')
			).toBeChecked();
			await page.getByTestId(`announces-${vendor.id}-added`).click();
			await expect(page.getByTestId('save-bar-changes')).toContainText(
				'Angekündigte Unterauftragsverarbeiter'
			);
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await links(fx.db, id)).toEqual([{ id: vendor.id, direction: 'added' }]);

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

			const message = await openConfirm(page, 'delete');
			await page.getByTestId('delete-confirm').click();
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

test.describe('update editor without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	test('names a subprocessor with its direction, and keeps those named before', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx, new Date('2026-02-01T00:00:00Z'));
			const [before, next] = [await seedSubprocessor(fx), await seedSubprocessor(fx)];
			await setUpdateSubprocessors(fx.db, id, [{ id: before.id, direction: 'removed' }]);
			await signInAsAdmin(page);
			await page.goto(`/de/admin/updates/${id}`);

			await page
				.locator('select[name="subprocessor_noscript"]')
				.selectOption([before.id, `${next.id}:removed`]);
			await page.getByTestId('save-bar-save').click();
			await expect(page.getByTestId(`announces-row-${next.id}`)).toBeVisible();
			expect((await links(fx.db, id)).map((link) => link.direction)).toEqual([
				'removed',
				'removed'
			]);
		} finally {
			await fx.close();
		}
	});
});

test.describe('update list', () => {
	test('lists a post that announces two subprocessors of one name', async ({ page }) => {
		const fx = openDb();
		try {
			const { id } = await seed(fx, new Date('2026-01-01T00:00:00Z'));
			const [one, two] = [await seedSubprocessor(fx), await seedSubprocessor(fx)];
			await updateSubprocessor(fx.db, two.id, { name: one.name });
			await setUpdateSubprocessors(fx.db, id, [
				{ id: one.id, direction: 'added' },
				{ id: two.id, direction: 'added' }
			]);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/updates');
			await expect(
				page.getByTestId(`updates-${id}`).getByText(`Aufnahme: ${one.name}`)
			).toHaveCount(2);
		} finally {
			await fx.close();
		}
	});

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

			await page.getByTestId('updates-kind-advisory').click();
			await expect(page).toHaveURL(/segment=draft&kind=advisory/);
			await expect(page.getByTestId(`updates-${draft.id}`)).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});
});
