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
	// Renamed: the browser callbacks here read the page's `document`.
	document as documentTable,
	documentCategory
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait, openConfirm } from '../helpers/admin';
import { editDuringSave, saveKeepingForm } from '../helpers/editor';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';

type Db = ReturnType<typeof createDb>['db'];

// Per test: a shared one is closed by `afterAll` while a timed-out test still cleans up.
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

// The database is shared: assert only inside this category's section.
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

async function orderIn(page: Page, categoryId: string) {
	const testIds = await page
		.getByTestId(`faq-section-${categoryId}`)
		.locator('tr[data-testid]')
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid') ?? ''));
	return testIds.map((testId) => testId.replace(/^faq-/, ''));
}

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

			await createAnswer(fx.db, { slug: `faq-${suffix}-4`, categoryId });

			await page.getByTestId(`faq-menu-${ids[2]}`).click();
			await page.getByTestId(`faq-${ids[2]}`).getByTestId('move-up').click();

			await expect(page.getByTestId('reorder-refused')).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('a refusal other than a changed list says why', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids } = await seedCategory(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/faq');
			await page.route(/reorder/, (route) =>
				route.fulfill({
					json: {
						type: 'failure',
						status: 400,
						data: JSON.stringify([{ field: 1, message: 2 }, 'ids', 'too-many'])
					}
				})
			);
			await page.getByTestId(`faq-menu-${ids[2]}`).click();
			await page.getByTestId(`faq-${ids[2]}`).getByTestId('move-up').click();
			await expect(page.getByTestId('reorder-refused')).toContainText('mehr als 2');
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

async function seedOtherCategory(fx: Fixture, suffix: string) {
	const name = `Andere ${suffix}`;
	const id = await insertAnswerCategory(fx.db, `other-${suffix}`, { names: { de: name } });
	fx.categories.push(id);
	return { id, name };
}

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

test('a category offers to remove a name in any language but the default', async ({ page }) => {
	const fx = openDb();
	try {
		const { categoryId, name } = await seedCategory(fx);
		await signInAsAdmin(page);
		await gotoAdmin(page, `/de/admin/faq/categories/${categoryId}`);

		await expect(page.getByTestId('category-name-de')).toHaveValue(name);
		await expect(page.getByTestId('remove-translation-de')).toHaveCount(0);
		await page.getByTestId('locale-tab-en').click();
		await expect(page.getByTestId('remove-translation-en')).toBeVisible();
	} finally {
		await fx.close();
	}
});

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

			await expect(page.getByTestId('answer-framework-ref-0')).toHaveValue('EKM-01');
			await expect(page.getByTestId('answer-variant-new')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	const phrasingsOf = async (db: Db, answerId: string) =>
		(
			await db
				.select({ question: answerVariant.question })
				.from(answerVariant)
				.where(eq(answerVariant.answerId, answerId))
		)
			.map((row) => row.question)
			.sort();

	/** With both languages, a reference, a mapping and a phrasing, opened from the list by its link. */
	async function openFull(page: Page, fx: Fixture) {
		const { ids, suffix } = await seedCategory(fx);
		const answerId = ids[0]!;
		const documentId = await seedDocument(fx, suffix);
		await setAnswerTranslation(fx.db, answerId, 'en', {
			question: `Question ${suffix}?`,
			answer: 'Answer.'
		});
		await fx.db
			.insert(answerReference)
			.values({ answerId, kind: 'document', targetId: documentId });
		await fx.db
			.insert(answerFrameworkRef)
			.values({ answerId, framework: 'caiq-v4', ref: 'EKM-01' });
		await addAnswerVariant(fx.db, {
			answerId,
			locale: 'de',
			question: `Alt ${suffix}`,
			normalized: `alt ${suffix}`,
			source: 'staff'
		});
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/faq');
		await page.getByTestId(`faq-${answerId}`).getByRole('link').click();
		await expect(page.getByTestId('translation-question-de')).toHaveValue(`Frage 1 ${suffix}?`);
		return { answerId, documentId, suffix };
	}

	async function storedText(db: Db, answerId: string, locale: string) {
		const [row] = await db
			.select({ question: answerTranslation.question, answer: answerTranslation.answer })
			.from(answerTranslation)
			.where(and(eq(answerTranslation.answerId, answerId), eq(answerTranslation.locale, locale)));
		return row;
	}

	test('saves one after the other keep every field', async ({ page }) => {
		const fx = openDb();
		try {
			const { answerId, documentId, suffix } = await openFull(page, fx);

			await page.getByTestId('translation-question-de').fill(`Neu ${suffix}?`);
			await saveKeepingForm(page);
			await page.getByTestId('answer-tier').selectOption('public');
			await saveKeepingForm(page);
			await page.getByTestId('answer-framework-ref-0').fill('EKM-02');
			await saveKeepingForm(page);
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-answer-en').fill('New.');
			await saveKeepingForm(page);

			expect(await storedText(fx.db, answerId, 'de')).toEqual({
				question: `Neu ${suffix}?`,
				answer: 'Antwort 1.'
			});
			expect(await storedText(fx.db, answerId, 'en')).toEqual({
				question: `Question ${suffix}?`,
				answer: 'New.'
			});
			expect(
				await fx.db
					.select({ ref: answerFrameworkRef.ref })
					.from(answerFrameworkRef)
					.where(eq(answerFrameworkRef.answerId, answerId))
			).toEqual([{ ref: 'EKM-02' }]);
			expect(
				await fx.db
					.select({ targetId: answerReference.targetId })
					.from(answerReference)
					.where(eq(answerReference.answerId, answerId))
			).toEqual([{ targetId: documentId }]);
			expect(await phrasingsOf(fx.db, answerId)).toEqual([`Alt ${suffix}`]);
		} finally {
			await fx.close();
		}
	});

	test('a text, a mapping and a reference edited while a save runs stay', async ({ page }) => {
		const fx = openDb();
		try {
			const { answerId, documentId, suffix } = await openFull(page, fx);
			const question = page.getByTestId('translation-question-de');

			await question.fill(`Eins ${suffix}?`);
			await editDuringSave(
				page,
				() => page.getByTestId('translation-answer-de').fill('Zwei.'),
				'Antwort (Deutsch)'
			);
			await editDuringSave(page, () => question.fill(`Drei ${suffix}?`), 'Frage (Deutsch)');
			await editDuringSave(
				page,
				() => page.getByTestId('answer-framework-ref-0').fill('EKM-03'),
				'Fragen aus Rahmenwerken'
			);
			await editDuringSave(
				page,
				() => page.getByTestId(`reference-chip-${documentId}`).getByRole('button').click(),
				'Verweise'
			);
			await editDuringSave(
				page,
				async () => {
					await page.getByTestId('reference-add').click();
					await page.getByTestId(`reference-option-${documentId}`).click();
				},
				'Verweise'
			);
			await saveKeepingForm(page);

			expect(await storedText(fx.db, answerId, 'de')).toEqual({
				question: `Drei ${suffix}?`,
				answer: 'Zwei.'
			});
			expect(
				await fx.db
					.select({ ref: answerFrameworkRef.ref })
					.from(answerFrameworkRef)
					.where(eq(answerFrameworkRef.answerId, answerId))
			).toEqual([{ ref: 'EKM-03' }]);
			expect(
				await fx.db
					.select({ targetId: answerReference.targetId })
					.from(answerReference)
					.where(eq(answerReference.answerId, answerId))
			).toEqual([{ targetId: documentId }]);
		} finally {
			await fx.close();
		}
	});

	test('phrasings added, taken back and removed while a save runs end as last chosen', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { answerId, suffix } = await openFull(page, fx);
			const [old] = await fx.db
				.select({ id: answerVariant.id })
				.from(answerVariant)
				.where(eq(answerVariant.answerId, answerId));
			const label = 'Andere Formulierungen';
			const field = page.getByTestId('answer-variant-question');
			const add = async (question: string) => {
				await field.fill(question);
				await page.getByTestId('answer-variant-add').click();
			};
			const unsaved = page.getByTestId('answer-variant-new');

			await add(`A ${suffix}`);
			await editDuringSave(page, () => add(`B ${suffix}`), label);
			await expect(unsaved).toHaveCount(1);
			await expect(unsaved).toContainText(`B ${suffix}`);

			await editDuringSave(
				page,
				() =>
					unsaved
						.filter({ hasText: `B ${suffix}` })
						.getByRole('button')
						.click(),
				label
			);
			await expect(unsaved).toHaveCount(0);
			expect(await phrasingsOf(fx.db, answerId)).toEqual([
				`A ${suffix}`,
				`Alt ${suffix}`,
				`B ${suffix}`
			]);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			expect(await phrasingsOf(fx.db, answerId)).toEqual([`A ${suffix}`, `Alt ${suffix}`]);

			await page.getByTestId(`answer-variant-delete-${old!.id}`).click();
			await editDuringSave(
				page,
				() => page.getByTestId(`answer-variant-delete-${old!.id}`).click(),
				label
			);
			await expect(unsaved).toContainText(`Alt ${suffix}`);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			await expect(unsaved).toHaveCount(0);
			expect(await phrasingsOf(fx.db, answerId)).toEqual([`A ${suffix}`, `Alt ${suffix}`]);
		} finally {
			await fx.close();
		}
	});

	test('a phrasing typed without pressing "Add" is saved, and does not block the next save', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { answerId, suffix } = await openFull(page, fx);
			const field = page.getByTestId('answer-variant-question');
			const [old] = await fx.db
				.select({ id: answerVariant.id })
				.from(answerVariant)
				.where(eq(answerVariant.answerId, answerId));

			await field.fill(`Ohne Knopf ${suffix}`);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			await expect(field).toHaveValue('');
			await page.getByTestId(`answer-variant-delete-${old!.id}`).click();
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			expect(await phrasingsOf(fx.db, answerId)).toEqual([`Ohne Knopf ${suffix}`]);

			await field.fill(`Noch eine ${suffix}`);
			await editDuringSave(
				page,
				() =>
					page
						.getByTestId(/^answer-variant-delete-/)
						.first()
						.click(),
				'Andere Formulierungen'
			);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			await expect(field).toHaveValue('');
			expect(await phrasingsOf(fx.db, answerId)).toEqual([`Noch eine ${suffix}`]);
		} finally {
			await fx.close();
		}
	});

	test('an emptied question is reported at the question, in its language', async ({ page }) => {
		const fx = openDb();
		try {
			const { answerId, suffix } = await openFull(page, fx);
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-question-en').fill('');
			await page.getByTestId('translation-answer-en').fill('');
			await page.getByTestId('locale-tab-de').click();
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('translation-question-en')).toBeVisible();
			await expect(page.getByText('nicht durch Leeren entfernen')).toBeVisible();
			await expect(page.getByTestId('answer-variant-error')).toHaveCount(0);
			expect((await storedText(fx.db, answerId, 'en'))?.question).toBe(`Question ${suffix}?`);
		} finally {
			await fx.close();
		}
	});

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

			await expect(page.getByTestId('publish-sentence')).toHaveText(
				'Nicht veröffentlicht. Auf der Stufe „Auf Anfrage“ steht sie auch veröffentlicht nicht auf der FAQ-Seite, die nur öffentliche Antworten zeigt.'
			);
			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(page.getByTestId('editor-state')).toHaveText('Veröffentlicht, nicht öffentlich');
			await expect(page.getByTestId('save-bar-save')).toHaveCount(0);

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

			await page.getByTestId('translation-answer-de').fill(`Geändert ${suffix}.`);
			await expect(page.getByTestId('publish-toggle')).toBeDisabled();
			await expect(page.getByTestId('answer-mark-reviewed')).toBeDisabled();
			await expect(page.getByTestId('answer-auto-send')).toBeDisabled();
		} finally {
			await fx.close();
		}
	});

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
			await expect(page.getByTestId('answer-auto-send')).toBeDisabled();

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

			const asked = await openConfirm(page, 'delete');
			await page.getByTestId('delete-confirm').click();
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
			expect((await eventsOf(fx.db, answerId)).sort()).toEqual(
				['answer.references_set', 'answer.variant_added'].sort()
			);

			await addAnswerVariant(fx.db, {
				answerId,
				locale: 'de',
				question: `Dazwischen ${suffix}`,
				normalized: `dazwischen ${suffix}`,
				source: 'agent'
			});
			await page.getByTestId(`answer-variant-${variant!.id}`).getByRole('checkbox').check();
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
