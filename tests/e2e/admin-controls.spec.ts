import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import {
	createControl,
	createControlGroup,
	setControlGroupTranslation,
	setControlTranslation
} from '../../src/lib/server/content/controls';
import { createCategory, createDocument } from '../../src/lib/server/content/documents';
import { createDb } from '../../src/lib/server/db';
import {
	auditEvent,
	control,
	controlEvidence,
	controlGroup,
	controlTranslation,
	// Renamed: the browser callbacks in this file read the page's `document`.
	document as documentTable,
	documentCategory
} from '../../src/lib/server/db/schema';
import {
	gotoAdmin,
	openConfirm,
	signInAsAdmin,
	signInAsApprover,
	submitAndWait
} from '../helpers/admin';

type Db = ReturnType<typeof createDb>['db'];

/**
 * A connection per test, closed in the test's own `finally`: one shared from
 * `beforeAll` is closed by `afterAll` while a timed-out test's cleanup still
 * needs it, and the group it seeded is then left behind. Every row a test
 * seeds is noted here the moment it exists, so `close` removes it even when
 * seeding fails part-way.
 */
function openDb() {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const groups: string[] = [];
	const categories: string[] = [];
	return {
		db,
		groups,
		categories,
		async close() {
			try {
				for (const id of groups) await removeGroup(db, id);
				for (const id of categories) {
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
 * One group of three controls, named in German, in a database shared with
 * every other `app` spec: each test asserts inside its own group's section,
 * so the groups other files leave behind never enter an assertion.
 */
async function seedGroup({ db, groups }: Fixture) {
	const suffix = randomUUID().slice(0, 8);
	const groupId = await createControlGroup(db, { slug: `order-${suffix}` });
	groups.push(groupId);
	const groupName = `Reihenfolge ${suffix}`;
	await setControlGroupTranslation(db, groupId, 'de', { name: groupName, description: null });

	const ids: string[] = [];
	for (const [position, n] of [1, 2, 3].entries()) {
		const id = await createControl(db, { slug: `order-${suffix}-${n}`, groupId, position });
		await setControlTranslation(db, id, 'de', {
			title: `Maßnahme ${n} ${suffix}`,
			description: null
		});
		ids.push(id);
	}
	return { groupId, groupName, ids, suffix };
}

async function removeGroup(db: Db, groupId: string) {
	await db.delete(control).where(eq(control.groupId, groupId));
	await db.delete(controlGroup).where(eq(controlGroup.id, groupId));
}

/** The section's rows as their control ids, in the order on screen. */
async function orderIn(page: Page, groupId: string) {
	const testIds = await page
		.getByTestId(`control-section-${groupId}`)
		.locator('tr[data-testid]')
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid') ?? ''));
	return testIds.map((testId) => testId.replace(/^control-/, ''));
}

/**
 * A move submits the section's form; the page then reloads its data and the
 * submit guard clears `data-submitting`. Waiting for both means the reload that
 * follows reads what the action wrote.
 */
async function moved(page: Page, move: () => Promise<unknown>) {
	await Promise.all([
		page.waitForResponse(
			(response) => response.request().method() === 'POST' && response.url().includes('reorder')
		),
		move()
	]);
	await page.waitForFunction(() => !('submitting' in document.documentElement.dataset));
}

test.describe('controls list', () => {
	test('controls are listed by group, with names, and reordered from the keyboard', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { groupId, groupName, ids } = await seedGroup(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/controls');

			const section = page.getByTestId(`control-section-${groupId}`);
			await expect(section.getByRole('columnheader', { name: groupName })).toBeVisible();
			expect(await orderIn(page, groupId)).toEqual(ids);

			await page.getByTestId(`control-menu-${ids[2]}`).click();
			await moved(page, () => page.getByTestId(`control-${ids[2]}`).getByTestId('move-up').click());

			await gotoAdmin(page, '/de/admin/controls');
			expect(await orderIn(page, groupId)).toEqual([ids[0], ids[2], ids[1]]);
		} finally {
			await fx.close();
		}
	});

	test('a control is reordered by dragging', async ({ page }) => {
		const fx = openDb();
		// The list is the first console page that drags: a library that wrote a
		// style attribute or injected a stylesheet would be refused by
		// `style-src 'self'`, and the drag would still appear to work. No page
		// reports a violation on load, so none at all is the bar.
		await page.addInitScript(() => {
			const seen: string[] = [];
			(window as unknown as { cspViolations: string[] }).cspViolations = seen;
			document.addEventListener('securitypolicyviolation', (event) =>
				seen.push(`${event.violatedDirective} ${event.sourceFile}:${event.lineNumber}`)
			);
		});
		const violations = () =>
			page.evaluate(() => [...(window as unknown as { cspViolations: string[] }).cspViolations]);
		try {
			const { groupId, ids } = await seedGroup(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/controls');
			expect(await violations()).toEqual([]);

			await moved(page, () =>
				page.getByTestId(`control-handle-${ids[0]}`).dragTo(page.getByTestId(`control-${ids[1]}`))
			);
			expect(await violations()).toEqual([]);

			await gotoAdmin(page, '/de/admin/controls');
			expect(await orderIn(page, groupId)).toEqual([ids[1], ids[0], ids[2]]);
		} finally {
			await fx.close();
		}
	});

	// Two moves in one task: the second finds the page's one submit taken by the
	// first group's, and must not leave its row in an order nobody saved.
	test('a move that loses its turn to another is taken back', async ({ page }) => {
		const fx = openDb();
		try {
			const one = await seedGroup(fx);
			const two = await seedGroup(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/controls');

			await moved(page, () =>
				page.evaluate(
					(testIds) => {
						for (const testId of testIds) {
							document
								.querySelector(`[data-testid="${testId}"]`)!
								.dispatchEvent(
									new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true })
								);
						}
					},
					[`control-handle-${one.ids[2]}`, `control-handle-${two.ids[2]}`]
				)
			);
			expect(await orderIn(page, one.groupId)).toEqual([one.ids[0], one.ids[2], one.ids[1]]);
			expect(await orderIn(page, two.groupId)).toEqual(two.ids);
			await expect(page.getByTestId('control-announcement')).toHaveText(
				`Maßnahme 3 ${two.suffix} wurde nicht verschoben. Bitte versuchen Sie es noch einmal.`
			);

			// A submit that sends nothing is taken back too, and holds up no later move.
			const section = page.getByTestId(`control-section-${two.groupId}`);
			await page.evaluate(() => {
				const real = HTMLFormElement.prototype.requestSubmit;
				HTMLFormElement.prototype.requestSubmit = function () {
					HTMLFormElement.prototype.requestSubmit = real;
				};
			});
			await section.getByTestId(`control-handle-${two.ids[1]}`).press('Alt+ArrowUp');
			await expect(page.getByTestId('control-announcement')).toContainText(
				`Maßnahme 2 ${two.suffix} wurde nicht verschoben.`
			);
			await expect(page.getByTestId(`control-handle-${two.ids[1]}`)).toBeFocused();
			expect(await orderIn(page, two.groupId)).toEqual(two.ids);
			await moved(page, () =>
				section.getByTestId(`control-handle-${two.ids[1]}`).press('Alt+ArrowUp')
			);
			expect(await orderIn(page, two.groupId)).toEqual([two.ids[1], two.ids[0], two.ids[2]]);
		} finally {
			await fx.close();
		}
	});

	// The other move fails after this one was taken back: both are said.
	test('a move taken back is still said when the one before it is refused', async ({ page }) => {
		const fx = openDb();
		try {
			const one = await seedGroup(fx);
			const two = await seedGroup(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/controls');
			await createControl(fx.db, {
				slug: `order-${one.suffix}-4`,
				groupId: one.groupId,
				position: 3
			});

			await moved(page, () =>
				page.evaluate(
					(testIds) => {
						for (const testId of testIds) {
							document
								.querySelector(`[data-testid="${testId}"]`)!
								.dispatchEvent(
									new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true })
								);
						}
					},
					[`control-handle-${one.ids[2]}`, `control-handle-${two.ids[2]}`]
				)
			);
			await expect(page.getByTestId('reorder-refused')).toBeVisible();
			await expect(page.getByTestId('control-announcement')).toContainText(
				`Maßnahme 3 ${two.suffix} wurde nicht verschoben.`
			);
		} finally {
			await fx.close();
		}
	});

	test('a stale reorder is refused', async ({ page }) => {
		const fx = openDb();
		try {
			const { groupId, ids, suffix } = await seedGroup(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/controls');

			// Somebody else adds a control to the group after the page loaded, so
			// the order the page submits no longer names every control in it.
			await createControl(fx.db, { slug: `order-${suffix}-4`, groupId, position: 3 });

			await page.getByTestId(`control-menu-${ids[2]}`).click();
			await page.getByTestId(`control-${ids[2]}`).getByTestId('move-up').click();

			await expect(page.getByTestId('reorder-refused')).toBeVisible();
		} finally {
			await fx.close();
		}
	});
});

/** A second group to move a control into, named in German as the select shows it. */
async function seedOtherGroup({ db, groups }: Fixture, suffix: string) {
	const id = await createControlGroup(db, { slug: `other-${suffix}` });
	groups.push(id);
	const name = `Andere ${suffix}`;
	await setControlGroupTranslation(db, id, 'de', { name, description: null });
	return { id, name };
}

/** Two documents to link as evidence, titled by their slugs. */
async function seedDocuments({ db, categories }: Fixture, suffix: string) {
	const categoryId = await createCategory(db, { slug: `evidence-${suffix}` });
	categories.push(categoryId);
	const first = await createDocument(db, { slug: `evidence-a-${suffix}`, categoryId });
	const second = await createDocument(db, { slug: `evidence-b-${suffix}`, categoryId });
	return { first, second };
}

async function linkedEvidence(db: Db, controlId: string) {
	const rows = await db
		.select({ documentId: controlEvidence.documentId })
		.from(controlEvidence)
		.where(eq(controlEvidence.controlId, controlId));
	return rows.map((row) => row.documentId);
}

test.describe('controls editor', () => {
	test('one save writes the group and both languages', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			const other = await seedOtherGroup(fx, suffix);
			const controlId = ids[0]!;
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);

			await page.getByTestId('translation-title-de').fill(`Neu ${suffix}`);
			await expect(page.getByTestId('locale-tab-en')).toHaveAttribute('aria-pressed', 'false');
			await page.getByTestId('locale-tab-en').click();
			await expect(page.getByTestId('locale-tab-en')).toHaveAttribute('aria-pressed', 'true');
			await expect(page.getByTestId('locale-tab-de')).toHaveAttribute('aria-pressed', 'false');
			await page.getByTestId('translation-title-en').fill(`New ${suffix}`);
			await page.locator('select[name="groupId"]').selectOption({ label: other.name });
			await submitAndWait(page, 'save-bar-save', '?/save');

			await gotoAdmin(page, `/de/admin/controls/${controlId}`);
			await expect(page.getByTestId('translation-title-de')).toHaveValue(`Neu ${suffix}`);
			await expect(page.getByTestId('translation-title-en')).toHaveValue(`New ${suffix}`);
			await expect(page.locator('select[name="groupId"]')).toHaveValue(other.id);

			const events = await fx.db
				.select({ action: auditEvent.action })
				.from(auditEvent)
				.where(and(eq(auditEvent.subjectType, 'control'), eq(auditEvent.subjectId, controlId)));
			expect(events.map((event) => event.action)).toEqual(
				expect.arrayContaining(['control.updated', 'control.translation.updated'])
			);

			// The history's way to the whole record: the audit log, narrowed to this control.
			await page.getByTestId('history-all').click();
			await expect(page.getByTestId('audit-filter-subject')).toBeVisible();
			const actions = await page.getByTestId(/^audit-action-/).allTextContents();
			expect(actions.length).toBeGreaterThanOrEqual(2);
			for (const action of actions) expect(action).toContain('control.');
		} finally {
			await fx.close();
		}
	});

	// The audit log is admin only: an approver is not offered a link that answers 403.
	test("an approver's history has no link to the audit log", async ({ page }) => {
		const fx = openDb();
		try {
			const { ids } = await seedGroup(fx);
			await signInAsApprover(page);
			await gotoAdmin(page, `/de/admin/controls/${ids[0]}`);
			await expect(page.getByTestId('history')).toBeVisible();
			await expect(page.getByTestId('history-all')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	// The English title is the second step; past the operation's bound it is
	// refused, and the group the first step already wrote must roll back with it.
	test('a refused save writes nothing', async ({ page }) => {
		const fx = openDb();
		try {
			const { groupId, ids, suffix } = await seedGroup(fx);
			const other = await seedOtherGroup(fx, suffix);
			const controlId = ids[0]!;
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);

			await page.locator('select[name="groupId"]').selectOption({ label: other.name });
			await page.getByTestId('locale-tab-en').click();
			// Past the field's own `maxlength`, as a client without it would send.
			await page
				.getByTestId('translation-title-en')
				.evaluate((field) => field.removeAttribute('maxlength'));
			await page.getByTestId('translation-title-en').fill('x'.repeat(20_001));
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('translation-too-long-en')).toBeVisible();

			// The form is still dirty, so leaving asks; the answer is to leave.
			page.once('dialog', (dialog) => dialog.accept());
			await page.reload();
			await expect(page.locator('select[name="groupId"]')).toHaveValue(groupId);
			const [row] = await fx.db
				.select({ groupId: control.groupId })
				.from(control)
				.where(eq(control.id, controlId));
			expect(row?.groupId).toBe(groupId);
		} finally {
			await fx.close();
		}
	});

	// Saved from the German tab, so the refusal has to open the language it is
	// about: the text cannot be removed, and "saved" would be untrue.
	test('emptying a saved translation is refused on its own language tab', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			const controlId = ids[0]!;
			await setControlTranslation(fx.db, controlId, 'en', {
				title: `Kept ${suffix}`,
				description: null
			});
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);

			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-title-en').fill('');
			await page.getByTestId('locale-tab-de').click();
			await expect(page.getByTestId('translation-title-en')).toBeHidden();
			await submitAndWait(page, 'save-bar-save', '?/save');

			await expect(page.getByTestId('translation-error-en')).toHaveText(
				'Eine gespeicherte Übersetzung lässt sich nicht durch Leeren entfernen. Geben Sie den Text wieder ein.'
			);
			await expect(page.getByTestId('translation-title-en')).toBeVisible();
			// Still unsaved, so the bar still says so.
			await expect(page.getByTestId('save-bar-changes')).toBeVisible();

			// Another language can be opened again: the refusal opens its tab once.
			await page.getByTestId('locale-tab-de').click();
			await expect(page.getByTestId('translation-title-de')).toBeVisible();

			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-title-en').fill(`Changed ${suffix}`);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			const [row] = await fx.db
				.select({ title: controlTranslation.title })
				.from(controlTranslation)
				.where(
					and(eq(controlTranslation.controlId, controlId), eq(controlTranslation.locale, 'en'))
				);
			expect(row?.title).toBe(`Changed ${suffix}`);
		} finally {
			await fx.close();
		}
	});

	// The page's `maxlength` counts a line break as one character and the form
	// sends two, so a text that just fits was once refused.
	test('a text that fills its field with line breaks is saved', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids } = await seedGroup(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${ids[0]}`);
			const text = `${'Zeile\n'.repeat(3_333)}xx`;
			await page.getByTestId('translation-description-de').fill(text);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			const [row] = await fx.db
				.select({ description: controlTranslation.description })
				.from(controlTranslation)
				.where(eq(controlTranslation.controlId, ids[0]!));
			expect(row!.description).toBe(text);
		} finally {
			await fx.close();
		}
	});

	test('the rail says what saving does', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${ids[0]}`);

			await expect(page.getByTestId('publish-sentence')).toHaveText(
				'Nicht veröffentlicht. Nur hier in der Konsole sichtbar.'
			);
			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(page.getByTestId('publish-sentence')).toHaveText(
				'Im Portal sichtbar. Was Sie speichern, erscheint dort innerhalb von 60 Sekunden.'
			);

			await page.getByTestId('translation-title-de').fill(`Live ${suffix}`);
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern, live im Portal');
		} finally {
			await fx.close();
		}
	});

	test('publishing waits for unsaved changes', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${ids[0]}`);

			await page.getByTestId('translation-title-de').fill(`Entwurf ${suffix}`);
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
			const { ids, suffix } = await seedGroup(fx);
			await signInAsAdmin(page);
			const path = `/de/admin/controls/${ids[0]}`;
			await gotoAdmin(page, path);
			const documents = page
				.getByRole('navigation', { name: 'Verwaltung' })
				.getByRole('link', { name: 'Dokumente', exact: true });

			await page.getByTestId('translation-title-de').fill(`Verlassen ${suffix}`);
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

	// The picker changes the form by script; the save bar must still see it, and
	// the keyboard must stay with the picker as its buttons come and go.
	test('evidence is linked and unlinked from the picker', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			const { first, second } = await seedDocuments(fx, suffix);
			const controlId = ids[0]!;
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);
			// With JavaScript the hidden inputs submit, never the `<noscript>` select.
			await expect(page.locator('select[name="evidence_noscript"]')).toHaveCount(0);

			const add = page.getByTestId('evidence-add');
			await add.click();
			await expect(page.getByTestId(`evidence-option-${first}`)).toBeVisible();
			await page.getByRole('searchbox').fill(`evidence-b-${suffix}`);
			await expect(page.getByTestId(`evidence-option-${first}`)).toHaveCount(0);
			await page.getByTestId(`evidence-option-${second}`).click();
			const secondChip = page.getByTestId(`evidence-chip-${second}`);
			await expect(secondChip.getByRole('button')).toBeFocused();
			await expect(page.getByTestId('save-bar-changes')).toContainText('Nachweise');

			// Escape closes the search and hands the keyboard back to its button.
			await add.click();
			await expect(page.getByRole('searchbox')).toBeFocused();
			await page.keyboard.press('Escape');
			await expect(page.getByRole('searchbox')).toBeHidden();
			await expect(add).toBeFocused();

			await add.click();
			await page.getByTestId(`evidence-option-${first}`).click();
			// Nothing left to link says so, rather than showing an empty list. Narrowed
			// to this test's own documents: the picker lists every document in the
			// shared database, so "none at all left" holds only on an empty one.
			await add.click();
			await page.getByRole('searchbox').fill(suffix);
			await expect(page.getByTestId('evidence-none-left')).toHaveText(
				`Keine Treffer für ${suffix}`
			);
			await page.keyboard.press('Escape');

			await submitAndWait(page, 'save-bar-save', '?/save');
			// Stored as a set: the table has no order column.
			expect((await linkedEvidence(fx.db, controlId)).sort()).toEqual([first, second].sort());

			// Loaded with evidence, an unrelated edit is the only change counted.
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);
			await page.getByTestId('translation-title-de').fill(`Mit Nachweis ${suffix}`);
			await expect(page.getByTestId('save-bar-changes')).toHaveText(
				'1 ungespeicherte Änderung: Titel (Deutsch)'
			);
			await page.getByTestId('save-bar-discard').click();

			// Removing hands focus to the next chip, then to the last one left, then
			// to the add button.
			await page.getByTestId(`evidence-chip-${second}`).getByRole('button').click();
			await expect(page.getByTestId(`evidence-chip-${first}`).getByRole('button')).toBeFocused();
			await page.getByTestId(`evidence-chip-${first}`).getByRole('button').click();
			await expect(add).toBeFocused();
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await linkedEvidence(fx.db, controlId)).toEqual([]);
		} finally {
			await fx.close();
		}
	});

	// The save bar is in the server's HTML, so a save can be pressed before the
	// page's script has started. It must carry the evidence on screen: posted
	// without it, the save would unlink every document in the person's name.
	test('a save pressed before the page has started keeps the evidence', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			const { first } = await seedDocuments(fx, suffix);
			const controlId = ids[0]!;
			await fx.db.insert(controlEvidence).values({ controlId, documentId: first });
			await signInAsAdmin(page);

			// The app's own chunks never arrive: scripting is on, so `<noscript>` is
			// not built either, and the page stays as the server drew it.
			await page.route('**/_app/immutable/**', (route) => route.abort());
			const path = `/de/admin/controls/${controlId}`;
			await page.goto(path);
			await Promise.all([
				page.waitForResponse(
					(response) => response.request().method() === 'POST' && response.url().includes('?/save')
				),
				page.getByTestId('save-bar-save').click()
			]);
			await page.unroute('**/_app/immutable/**');

			await gotoAdmin(page, path);
			await expect(page.getByTestId(`evidence-chip-${first}`)).toBeVisible();
			expect(await linkedEvidence(fx.db, controlId)).toEqual([first]);
		} finally {
			await fx.close();
		}
	});

	// Drawn at once, the server's bar flashed up on every load until the page
	// had started and found nothing changed.
	test('the save bar is held back while the page starts, and discard keeps focus', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { ids } = await seedGroup(fx);
			await signInAsAdmin(page);
			let start = () => {};
			const started = new Promise<void>((resolve) => (start = resolve));
			await page.route('**/_app/immutable/**/*.js', async (route) => {
				await started;
				await route.continue();
			});
			await page.goto(`/de/admin/controls/${ids[0]}`, { waitUntil: 'commit' });
			const bar = page.getByTestId('save-bar');
			await bar.waitFor({ state: 'attached' });
			expect(await bar.evaluate((node) => getComputedStyle(node).visibility)).toBe('hidden');
			start();
			await expect(bar).toHaveCount(0);

			await page.getByTestId('translation-title-de').fill('Verworfen');
			await page.getByTestId('save-bar-discard').click();
			await expect(bar).toHaveCount(0);
			await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
			await expect(page.getByTestId('admin-announcement')).toHaveText('Änderungen verworfen.');
		} finally {
			await fx.close();
		}
	});

	test('the address is folded away and warns once published', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids } = await seedGroup(fx);
			await fx.db.update(control).set({ published: true }).where(eq(control.id, ids[1]!));
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${ids[0]}`);
			const slug = page.locator('input[name="slug"]');
			await expect(slug).toBeHidden();
			await page.getByTestId('address-edit').click();
			await expect(slug).toBeVisible();

			await gotoAdmin(page, `/de/admin/controls/${ids[1]}`);
			await page.getByTestId('address-edit').click();
			await expect(
				page.getByText('Wenn Sie sie ändern, funktionieren Links mit der alten Adresse nicht mehr.')
			).toBeVisible();
		} finally {
			await fx.close();
		}
	});
});

test.describe('controls create', () => {
	test('a control is created from the editor and lands in it', async ({ page }) => {
		const fx = openDb();
		try {
			const { groupId, groupName, suffix } = await seedGroup(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/controls/new');

			// The title has focus on arrival and the bar waits for a change.
			await expect(page.getByTestId('control-title')).toBeFocused();
			await expect(page.getByTestId('save-bar')).toBeHidden();
			await page.keyboard.type(`Anlegen ${suffix}`);
			await expect(page.getByTestId('save-bar-save')).toHaveText('Anlegen');
			await page.getByTestId('control-group').selectOption({ label: groupName });
			await page.getByTestId('control-status-in_progress').click();
			await page.getByTestId('control-description').fill(`Beschreibung ${suffix}`);
			await page.getByTestId('save-bar-save').click();

			await expect(page).toHaveURL(/\/admin\/controls\/[0-9a-f-]{36}$/);
			await expect(page.getByTestId('translation-title-de')).toHaveValue(`Anlegen ${suffix}`);
			await expect(page.getByTestId('translation-description-de')).toHaveValue(
				`Beschreibung ${suffix}`
			);
			await expect(page.locator('input[name="slug"]')).toHaveValue(`anlegen-${suffix}`);
			await expect(page.locator('select[name="groupId"]')).toHaveValue(groupId);
			await expect(page.getByTestId('control-status-in_progress').locator('input')).toBeChecked();
		} finally {
			await fx.close();
		}
	});
});

test.describe('controls editor without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	// The first press only opens the question, script or none.
	test('a delete is confirmed before anything goes', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			const controlId = ids[0]!;
			await fx.db
				.update(control)
				.set({ published: true, status: 'implemented' })
				.where(eq(control.id, controlId));
			await signInAsAdmin(page);
			await page.goto(`/de/admin/controls/${controlId}`);

			expect(await openConfirm(page, 'delete')).toBe(
				`Maßnahme „Maßnahme 1 ${suffix}“ mit allen Übersetzungen löschen? Sie verschwindet aus dem Portal, und Antworten in der Bibliothek, die auf sie verweisen, verlieren diesen Verweis; die verknüpften Dokumente bleiben erhalten. Das lässt sich nicht rückgängig machen.`
			);
			expect(await fx.db.$count(control, eq(control.id, controlId))).toBe(1);
			await page.getByTestId('delete-confirm').click();
			await expect(page).toHaveURL(/\/de\/admin\/controls$/);
			expect(await fx.db.$count(control, eq(control.id, controlId))).toBe(0);
		} finally {
			await fx.close();
		}
	});

	// The chips need a script; the `<noscript>` select is the whole selection then.
	test('evidence is linked through the select', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			const { first, second } = await seedDocuments(fx, suffix);
			const controlId = ids[0]!;
			await fx.db.insert(controlEvidence).values({ controlId, documentId: first });
			await signInAsAdmin(page);
			await page.goto(`/de/admin/controls/${controlId}`);

			// At once, not after the wait a page with scripts gives them.
			await expect(page.getByTestId('save-bar')).toBeVisible({ timeout: 1000 });
			const select = page.locator('select[name="evidence_noscript"]');
			await expect(select).toHaveValues([first]);
			await select.selectOption([first, second]);
			await page.getByTestId('save-bar-save').click();
			await expect(page.locator('select[name="evidence_noscript"]')).toHaveValues([first, second]);
			expect((await linkedEvidence(fx.db, controlId)).sort()).toEqual([first, second].sort());

			await page.locator('select[name="evidence_noscript"]').selectOption([second]);
			await page.getByTestId('save-bar-save').click();
			await expect(page.locator('select[name="evidence_noscript"]')).toHaveValues([second]);
			expect(await linkedEvidence(fx.db, controlId)).toEqual([second]);
		} finally {
			await fx.close();
		}
	});
});
