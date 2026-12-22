import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import {
	addAnswerVariant,
	createAnswer,
	setAnswerTranslation,
	updateAnswer
} from '../../src/lib/server/content/answers';
import { createCategory, createDocument } from '../../src/lib/server/content/documents';
import { createDb } from '../../src/lib/server/db';
import {
	answer,
	answerFrameworkRef,
	answerReference,
	answerTranslation,
	answerVariant,
	auditEvent,
	// Renamed: the browser callbacks in this file read the page's `document`.
	document as documentTable,
	documentCategory
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';

type Db = ReturnType<typeof createDb>['db'];

/**
 * A connection per test, closed in the test's own `finally`, and every row a
 * test seeds noted the moment it exists, so `close` removes it even when
 * seeding fails part-way (the controls spec says why).
 */
function openDb() {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const categories: string[] = [];
	const documentCategories: string[] = [];
	return {
		db,
		categories,
		documentCategories,
		async close() {
			try {
				await deleteAnswerCategories(db, categories);
				for (const id of documentCategories) {
					await db.delete(documentTable).where(eq(documentTable.categoryId, id));
					await db.delete(documentCategory).where(eq(documentCategory.id, id));
				}
			} finally {
				await close();
			}
		}
	};
}

type Fixture = ReturnType<typeof openDb>;

/**
 * One category of three answers, in a database shared with every other `app`
 * spec: each test asserts inside its own category's section, so what other
 * files leave behind never enters an assertion.
 */
async function seedCategory(fx: Fixture) {
	const suffix = randomUUID().slice(0, 8);
	const name = `Fragen ${suffix}`;
	const categoryId = await insertAnswerCategory(fx.db, `faq-${suffix}`, {
		names: { de: name, en: `Questions ${suffix}` }
	});
	fx.categories.push(categoryId);
	const ids: string[] = [];
	for (const n of [1, 2, 3]) {
		const id = await createAnswer(fx.db, { slug: `faq-${suffix}-${n}`, categoryId });
		await setAnswerTranslation(fx.db, id, 'de', {
			question: `Frage ${n} ${suffix}?`,
			answer: `Antwort ${n}.`
		});
		ids.push(id);
	}
	return { categoryId, name, ids, suffix };
}

/** The section's rows as their answer ids, in the order on screen. */
async function orderIn(page: Page, categoryId: string) {
	const testIds = await page
		.getByTestId(`faq-section-${categoryId}`)
		.locator('tr[data-testid]')
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid') ?? ''));
	return testIds.map((testId) => testId.replace(/^faq-/, ''));
}

/** A move submits the section's form; waits for it and for the reload after it. */
async function moved(page: Page, move: () => Promise<unknown>) {
	await Promise.all([
		page.waitForResponse(
			(response) => response.request().method() === 'POST' && response.url().includes('reorder')
		),
		move()
	]);
	await page.waitForFunction(() => !('submitting' in document.documentElement.dataset));
}

test.describe('faq list', () => {
	test('answers are listed by category, with names, and reordered from the keyboard', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { categoryId, name, ids } = await seedCategory(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/faq');

			const section = page.getByTestId(`faq-section-${categoryId}`);
			await expect(section.getByRole('columnheader', { name })).toBeVisible();
			expect(await orderIn(page, categoryId)).toEqual(ids);

			await page.getByTestId(`faq-menu-${ids[2]}`).click();
			await moved(page, () => page.getByTestId(`faq-${ids[2]}`).getByTestId('move-up').click());

			await gotoAdmin(page, '/de/admin/faq');
			expect(await orderIn(page, categoryId)).toEqual([ids[0], ids[2], ids[1]]);
		} finally {
			await fx.close();
		}
	});

	test('an answer is reordered by dragging', async ({ page }) => {
		const fx = openDb();
		try {
			const { categoryId, ids } = await seedCategory(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/faq');

			await moved(page, () =>
				page.getByTestId(`faq-handle-${ids[0]}`).dragTo(page.getByTestId(`faq-${ids[1]}`))
			);

			await gotoAdmin(page, '/de/admin/faq');
			expect(await orderIn(page, categoryId)).toEqual([ids[1], ids[0], ids[2]]);
		} finally {
			await fx.close();
		}
	});

	test('a stale reorder is refused', async ({ page }) => {
		const fx = openDb();
		try {
			const { categoryId, ids, suffix } = await seedCategory(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/faq');

			// Somebody else adds an answer to the category after the page loaded, so
			// the order the page submits no longer names every answer in it.
			await createAnswer(fx.db, { slug: `faq-${suffix}-4`, categoryId });

			await page.getByTestId(`faq-menu-${ids[2]}`).click();
			await page.getByTestId(`faq-${ids[2]}`).getByTestId('move-up').click();

			await expect(page.getByTestId('reorder-refused')).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('the status chip is the FAQ page’s truth, and a search that hides everything says so', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedCategory(fx);
			await updateAnswer(fx.db, ids[0]!, { published: true, tier: 'public' });
			await updateAnswer(fx.db, ids[1]!, { published: true, tier: 'request' });
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/faq');

			await expect(page.getByTestId(`faq-${ids[0]}`)).toContainText('Veröffentlicht');
			await expect(page.getByTestId(`faq-${ids[0]}`)).toContainText('Öffentlich');
			await expect(page.getByTestId(`faq-${ids[1]}`)).toContainText(
				'Veröffentlicht, nicht öffentlich'
			);
			await expect(page.getByTestId(`faq-${ids[2]}`)).toContainText('Entwurf');
			await expect(page.getByTestId(`faq-${ids[2]}`)).toContainText('Nie geprüft');

			// A filter hides rows, so moving is off until it is cleared.
			await page.getByTestId('faq-search').fill(`Frage 2 ${suffix}`);
			await expect(page.getByTestId(`faq-${ids[0]}`)).toHaveCount(0);
			await expect(page.getByTestId(`faq-handle-${ids[1]}`)).toBeDisabled();

			await page.getByTestId('faq-search').fill(`nichts ${randomUUID()}`);
			await expect(page.getByTestId('faq-no-matches')).toBeVisible();
		} finally {
			await fx.close();
		}
	});
});

/** A second category to move an answer into, named in German as the select shows it. */
async function seedOtherCategory(fx: Fixture, suffix: string) {
	const name = `Andere ${suffix}`;
	const id = await insertAnswerCategory(fx.db, `other-${suffix}`, { names: { de: name } });
	fx.categories.push(id);
	return { id, name };
}

/** A document to cite, titled by its slug. */
async function seedDocument(fx: Fixture, suffix: string) {
	const categoryId = await createCategory(fx.db, { slug: `faq-docs-${suffix}` });
	fx.documentCategories.push(categoryId);
	return createDocument(fx.db, { slug: `faq-doc-${suffix}`, categoryId });
}

async function eventsOf(db: Db, answerId: string) {
	const rows = await db
		.select({ action: auditEvent.action })
		.from(auditEvent)
		.where(and(eq(auditEvent.subjectType, 'answer'), eq(auditEvent.subjectId, answerId)));
	return rows.map((row) => row.action);
}

test.describe('faq editor', () => {
	test('one save writes the classification, both languages, citations, mappings and phrasings', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedCategory(fx);
			const other = await seedOtherCategory(fx, suffix);
			const documentId = await seedDocument(fx, suffix);
			const answerId = ids[0]!;
			const old = await fx.db
				.insert(answerVariant)
				.values({
					answerId,
					locale: 'de',
					question: `Alte Formulierung ${suffix}`,
					normalized: `alte formulierung ${suffix}`,
					source: 'agent'
				})
				.returning({ id: answerVariant.id });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/faq/${answerId}`);

			await page.getByTestId('translation-question-de').fill(`Neu ${suffix}?`);
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-question-en').fill(`New ${suffix}?`);
			await page.getByTestId('translation-answer-en').fill('Yes.');
			await page.getByTestId('answer-category').selectOption({ label: other.name });
			await page.getByTestId('answer-tier').selectOption('public');

			await page.getByTestId('reference-add').click();
			await page.getByRole('searchbox').fill(`faq-doc-${suffix}`);
			await page.getByTestId(`reference-option-${documentId}`).click();
			await expect(page.getByTestId(`reference-chip-${documentId}`)).toBeVisible();

			await page.getByTestId('answer-framework-ref-0').fill('ekm-01');

			await page.getByTestId(`answer-variant-delete-${old[0]!.id}`).click();
			await page.getByTestId('answer-variant-question').fill(`Andere Frage ${suffix}?`);
			await page.getByTestId('answer-variant-add').click();
			await expect(page.getByTestId('answer-variant-new')).toContainText(`Andere Frage ${suffix}?`);

			await expect(page.getByTestId('save-bar-changes')).toContainText('Verweise');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);

			const [row] = await fx.db.select().from(answer).where(eq(answer.id, answerId));
			expect(row).toMatchObject({ categoryId: other.id, tier: 'public' });
			const texts = await fx.db
				.select()
				.from(answerTranslation)
				.where(eq(answerTranslation.answerId, answerId));
			expect(Object.fromEntries(texts.map((text) => [text.locale, text.question]))).toEqual({
				de: `Neu ${suffix}?`,
				en: `New ${suffix}?`
			});
			expect(
				await fx.db
					.select({ targetId: answerReference.targetId })
					.from(answerReference)
					.where(eq(answerReference.answerId, answerId))
			).toEqual([{ targetId: documentId }]);
			expect(
				await fx.db
					.select({ ref: answerFrameworkRef.ref })
					.from(answerFrameworkRef)
					.where(eq(answerFrameworkRef.answerId, answerId))
			).toEqual([{ ref: 'EKM-01' }]);
			const variants = await fx.db
				.select({ question: answerVariant.question, source: answerVariant.source })
				.from(answerVariant)
				.where(eq(answerVariant.answerId, answerId));
			expect(variants).toEqual([{ question: `Andere Frage ${suffix}?`, source: 'staff' }]);
			expect(await eventsOf(fx.db, answerId)).toEqual(
				expect.arrayContaining([
					'answer.updated',
					'answer.translation.updated',
					'answer.references_set',
					'answer.framework_refs_set',
					'answer.variant_deleted',
					'answer.variant_added'
				])
			);

			// What the page shows after the save is what was stored: the mapping
			// as the operation keeps it, and no staged phrasing left over.
			await expect(page.getByTestId('answer-framework-ref-0')).toHaveValue('EKM-01');
			await expect(page.getByTestId('answer-variant-new')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	// The English answer is missing, so the translations step is refused, and
	// the category the first step already wrote must roll back with it.
	test('a refused save writes nothing', async ({ page }) => {
		const fx = openDb();
		try {
			const { categoryId, ids, suffix } = await seedCategory(fx);
			const other = await seedOtherCategory(fx, suffix);
			const answerId = ids[0]!;
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/faq/${answerId}`);

			await page.getByTestId('answer-category').selectOption({ label: other.name });
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-question-en').fill(`Only a question ${suffix}?`);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByText('Fehlt oder ist ungültig.')).toBeVisible();

			const [row] = await fx.db
				.select({ categoryId: answer.categoryId })
				.from(answer)
				.where(eq(answer.id, answerId));
			expect(row?.categoryId).toBe(categoryId);
			expect(await eventsOf(fx.db, answerId)).toEqual([]);
		} finally {
			await fx.close();
		}
	});

	test('the rail says where the answer is shown and what saving does', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedCategory(fx);
			const answerId = ids[0]!;
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/faq/${answerId}`);

			// A draft on the request tier: the FAQ page lists public answers only.
			await expect(page.getByTestId('publish-sentence')).toHaveText(
				'Nicht veröffentlicht. Auf der Stufe „Auf Anfrage“ steht sie auch veröffentlicht nicht auf der FAQ-Seite, die nur öffentliche Antworten zeigt.'
			);
			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht, nicht öffentlich');
			await expect(page.getByTestId('save-bar-save')).toHaveCount(0);

			// Moved to the public tier, the save says it goes live.
			await page.getByTestId('answer-tier').selectOption('public');
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern, live im Portal');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('publish-sentence')).toHaveText(
				'Auf der FAQ-Seite des Portals sichtbar. Was Sie speichern, erscheint dort innerhalb von 60 Sekunden.'
			);
			await expect(page.getByRole('link', { name: 'Im Portal ansehen' })).toHaveAttribute(
				'href',
				`/de/faq#question-faq-${suffix}-1`
			);

			// Unsaved changes hold the publish and the person's own claims.
			await page.getByTestId('translation-answer-de').fill(`Geändert ${suffix}.`);
			await expect(page.getByTestId('publish-toggle')).toBeDisabled();
			await expect(page.getByTestId('answer-mark-reviewed')).toBeDisabled();
			await expect(page.getByTestId('answer-auto-send')).toBeDisabled();
		} finally {
			await fx.close();
		}
	});

	// A review is a claim made in the person's name: its own action, confirmed,
	// never part of the save.
	test('marking reviewed states the claim first, and an unconfirmed one records nothing', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { ids } = await seedCategory(fx);
			const answerId = ids[0]!;
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/faq/${answerId}`);
			await expect(page.getByTestId('answer-state')).toContainText('noch nicht geprüft');
			// Only a published answer can be approved for sending without review.
			await expect(page.getByTestId('answer-auto-send')).toBeDisabled();

			// Opened and closed again: the claim was read, never made.
			await page.getByTestId('answer-mark-reviewed').click();
			await expect(
				page.getByText('in Ihrem Namen, dass Sie die gespeicherte Antwort')
			).toBeVisible();
			await page.getByTestId('answer-mark-reviewed').click();
			await expect(page.getByTestId('answer-mark-reviewed-confirm')).toBeHidden();
			expect(await eventsOf(fx.db, answerId)).toEqual([]);

			await page.getByTestId('answer-mark-reviewed').click();
			await submitAndWait(page, 'answer-mark-reviewed-confirm', '?/markReviewed');
			await expect(page.getByTestId('answer-state')).toContainText('geprüft am');
			// Done, so it no longer asks.
			await expect(page.getByTestId('answer-mark-reviewed-confirm')).toBeHidden();
			await expect(page.getByTestId('answer-mark-reviewed')).toBeFocused();
			await expect(page.getByTestId('admin-announcement')).toHaveText(
				'„Als geprüft markieren“ wurde ausgeführt.'
			);
			expect(await eventsOf(fx.db, answerId)).toEqual(['answer.reviewed']);
		} finally {
			await fx.close();
		}
	});

	// A save names what it removes: a phrasing an agent recorded after the page
	// loaded is not on the page, and the save must not delete it.
	test('a phrasing added after the page loaded survives a save that removes another', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedCategory(fx);
			const answerId = ids[0]!;
			const [old] = await fx.db
				.insert(answerVariant)
				.values({
					answerId,
					locale: 'de',
					question: `Alt ${suffix}`,
					normalized: `alt ${suffix}`,
					source: 'staff'
				})
				.returning({ id: answerVariant.id });
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/faq/${answerId}`);
			await addAnswerVariant(fx.db, {
				answerId,
				locale: 'de',
				question: `Vom Agenten ${suffix}`,
				normalized: `vom agenten ${suffix}`,
				source: 'agent'
			});

			await page.getByTestId(`answer-variant-delete-${old!.id}`).click();
			await submitAndWait(page, 'save-bar-save', '?/save');

			const left = await fx.db
				.select({ question: answerVariant.question })
				.from(answerVariant)
				.where(eq(answerVariant.answerId, answerId));
			expect(left).toEqual([{ question: `Vom Agenten ${suffix}` }]);
		} finally {
			await fx.close();
		}
	});

	test('leaving with unsaved changes asks', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedCategory(fx);
			const path = `/de/admin/faq/${ids[0]}`;
			await signInAsAdmin(page);
			await gotoAdmin(page, path);

			await page.getByTestId('translation-question-de').fill(`Verlassen ${suffix}?`);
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

	test('delete names what is lost, and lands on the list', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedCategory(fx);
			await addAnswerVariant(fx.db, {
				answerId: ids[0]!,
				locale: 'de',
				question: `Weg ${suffix}`,
				normalized: `weg ${suffix}`,
				source: 'staff'
			});
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/faq/${ids[0]}`);

			let asked = '';
			page.once('dialog', (dialog) => {
				asked = dialog.message();
				void dialog.accept();
			});
			await page.getByTestId('delete').click();
			await expect(page).toHaveURL(/\/de\/admin\/faq$/);
			expect(asked).toContain(`„Frage 1 ${suffix}?“`);
			expect(asked).toContain('anderen Formulierungen');
			expect(await fx.db.select().from(answer).where(eq(answer.id, ids[0]!))).toEqual([]);
		} finally {
			await fx.close();
		}
	});
});

test.describe('faq create', () => {
	test('an answer is created from the editor and lands in it, last in its category', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { categoryId, name, ids, suffix } = await seedCategory(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/faq/new');

			await expect(page.getByTestId('answer-question')).toBeFocused();
			await page.getByTestId('answer-question').fill(`Neue Frage ${suffix}?`);
			await page.getByTestId('answer-answer').fill('Ja.');
			await page.getByTestId('answer-category').selectOption({ label: name });
			await page.getByTestId('answer-tier').selectOption('public');
			await expect(page.getByTestId('save-bar-save')).toHaveText('Anlegen');
			await page.getByTestId('save-bar-save').click();
			await expect(page).toHaveURL(/\/de\/admin\/faq\/[0-9a-f-]{36}$/);
			await expect(page.getByTestId('editor-state')).toHaveText('Entwurf');

			const created = page.url().split('/').at(-1)!;
			const [row] = await fx.db.select().from(answer).where(eq(answer.id, created));
			expect(row).toMatchObject({ categoryId, tier: 'public', published: false, position: 3 });

			await gotoAdmin(page, '/de/admin/faq');
			expect(await orderIn(page, categoryId)).toEqual([...ids, created]);
		} finally {
			await fx.close();
		}
	});
});

test.describe('faq editor without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	// The chips need a script; the `<noscript>` select is the whole set then.
	test('references are set through the select, and a phrasing is added and removed', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedCategory(fx);
			const documentId = await seedDocument(fx, suffix);
			const answerId = ids[0]!;
			await signInAsAdmin(page);
			await page.goto(`/de/admin/faq/${answerId}`);

			const select = page.locator('select[name="reference_noscript"]');
			await select.selectOption([`document:${documentId}`]);
			await page.getByTestId('answer-variant-question').fill(`Ohne Skript ${suffix}?`);
			await page.getByTestId('save-bar-save').click();
			await expect(page.locator('select[name="reference_noscript"]')).toHaveValues([
				`document:${documentId}`
			]);
			const [variant] = await fx.db
				.select({ id: answerVariant.id })
				.from(answerVariant)
				.where(eq(answerVariant.answerId, answerId));
			expect(variant).toBeDefined();
			// Saved without JavaScript, nothing else was touched: no event about it.
			expect((await eventsOf(fx.db, answerId)).sort()).toEqual(
				['answer.references_set', 'answer.variant_added'].sort()
			);

			// One more arrives after this page loaded; the save names only its own.
			await addAnswerVariant(fx.db, {
				answerId,
				locale: 'de',
				question: `Dazwischen ${suffix}`,
				normalized: `dazwischen ${suffix}`,
				source: 'agent'
			});
			await page.locator(`input[name="variant_remove"][value="${variant!.id}"]`).check();
			await page.getByTestId('save-bar-save').click();
			await expect(page.getByTestId(`answer-variant-${variant!.id}`)).toHaveCount(0);
			expect(
				await fx.db
					.select({ question: answerVariant.question })
					.from(answerVariant)
					.where(eq(answerVariant.answerId, answerId))
			).toEqual([{ question: `Dazwischen ${suffix}` }]);
		} finally {
			await fx.close();
		}
	});
});
