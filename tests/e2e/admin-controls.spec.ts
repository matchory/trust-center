import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Route } from '@playwright/test';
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
	controlGroupTranslation,
	controlTranslation,
	// Renamed: the browser callbacks here read the page's `document`.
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
import { editDuringSave, formValues, holdPost, saveKeepingForm } from '../helpers/editor';
import { awaitHydration, gotoBeforeScripts } from '../helpers/hydration';

type Db = ReturnType<typeof createDb>['db'];

// Per test: a shared one is closed by `afterAll` while a timed-out test still cleans up.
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

// The database is shared: assert only inside this group's section.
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

async function orderIn(page: Page, groupId: string) {
	const testIds = await page
		.getByTestId(`control-section-${groupId}`)
		.locator('tr[data-testid]')
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid') ?? ''));
	return testIds.map((testId) => testId.replace(/^control-/, ''));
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
		// A drag library that `style-src 'self'` refuses would still appear to work.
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

	test.describe('with a finger', () => {
		test.use({ hasTouch: true });

		test('a control is reordered by dragging its handle, with no hold first', async ({ page }) => {
			const fx = openDb();
			try {
				const { groupId, ids } = await seedGroup(fx);
				await signInAsAdmin(page);
				await gotoAdmin(page, '/de/admin/controls');

				const handle = page.getByTestId(`control-handle-${ids[0]}`);
				// Near the edge of the window the list scrolls under the finger.
				await page
					.getByTestId(`control-${ids[1]}`)
					.evaluate((row) => row.scrollIntoView({ block: 'center' }));
				const from = (await handle.boundingBox())!;
				const to = (await page.getByTestId(`control-${ids[2]}`).boundingBox())!;
				const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
				const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 };

				const cdp = await page.context().newCDPSession(page);
				const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: object[]) =>
					cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points as never });
				await touch('touchStart', [start]);
				for (let step = 1; step <= 5; step++) {
					await touch('touchMove', [{ x: start.x, y: start.y + ((end.y - start.y) * step) / 5 }]);
				}
				await expect(page.getByTestId(`control-${ids[0]}`)).toHaveClass(/opacity-50/);
				await moved(page, () => touch('touchEnd', []));
				expect(await page.evaluate(() => getSelection()?.toString())).toBe('');

				await gotoAdmin(page, '/de/admin/controls');
				expect(await orderIn(page, groupId)).toEqual([ids[1], ids[2], ids[0]]);
			} finally {
				await fx.close();
			}
		});
	});

	// Both moves in one task, so the second finds the page's one submit taken.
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

			await createControl(fx.db, { slug: `order-${suffix}-4`, groupId, position: 3 });

			await page.getByTestId(`control-menu-${ids[2]}`).click();
			await page.getByTestId(`control-${ids[2]}`).getByTestId('move-up').click();

			await expect(page.getByTestId('reorder-refused')).toBeVisible();
		} finally {
			await fx.close();
		}
	});
});

async function seedOtherGroup({ db, groups }: Fixture, suffix: string) {
	const id = await createControlGroup(db, { slug: `other-${suffix}` });
	groups.push(id);
	const name = `Andere ${suffix}`;
	await setControlGroupTranslation(db, id, 'de', { name, description: null });
	return { id, name };
}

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

			await page.getByTestId('history-all').click();
			await expect(page.getByTestId('audit-filter-subject')).toBeVisible();
			const actions = await page.getByTestId(/^audit-action-/).allTextContents();
			expect(actions.length).toBeGreaterThanOrEqual(2);
			for (const action of actions) expect(action).toContain('control.');
		} finally {
			await fx.close();
		}
	});

	async function storedTexts(db: Db, controlId: string) {
		const rows = await db
			.select()
			.from(controlTranslation)
			.where(eq(controlTranslation.controlId, controlId));
		return Object.fromEntries(rows.map((row) => [row.locale, [row.title, row.description]]));
	}

	/** Published, with both texts in both languages, and opened from the list by its link. */
	async function openFull(page: Page, fx: Fixture) {
		const { groupId, ids, suffix } = await seedGroup(fx);
		const { first, second } = await seedDocuments(fx, suffix);
		const controlId = ids[0]!;
		await fx.db
			.update(control)
			.set({ published: true, status: 'in_progress' })
			.where(eq(control.id, controlId));
		await fx.db.insert(controlEvidence).values({ controlId, documentId: first });
		for (const locale of ['de', 'en']) {
			await setControlTranslation(fx.db, controlId, locale, {
				title: `T ${locale} ${suffix}`,
				description: `D ${locale} ${suffix}`
			});
		}
		await signInAsAdmin(page);
		await gotoAdmin(page, '/de/admin/controls');
		await page.getByTestId(`control-${controlId}`).getByRole('link').click();
		await expect(page.getByTestId('translation-title-de')).toHaveValue(`T de ${suffix}`);
		return { groupId, controlId, suffix, first, second };
	}

	test('saves one after the other keep every field', async ({ page }) => {
		const fx = openDb();
		try {
			const { groupId, controlId, suffix, first, second } = await openFull(page, fx);

			await page.getByTestId('translation-title-de').fill(`Neu ${suffix}`);
			await saveKeepingForm(page);
			await page.getByTestId('control-status-planned').click();
			await saveKeepingForm(page);
			await page.getByTestId('evidence-add').click();
			await page.getByTestId(`evidence-option-${second}`).click();
			await saveKeepingForm(page);
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-title-en').fill(`New ${suffix}`);
			await saveKeepingForm(page);

			expect(await storedTexts(fx.db, controlId)).toEqual({
				de: [`Neu ${suffix}`, `D de ${suffix}`],
				en: [`New ${suffix}`, `D en ${suffix}`]
			});
			const [row] = await fx.db.select().from(control).where(eq(control.id, controlId));
			expect(row).toMatchObject({ groupId, status: 'planned', published: true });
			expect((await linkedEvidence(fx.db, controlId)).sort()).toEqual([first, second].sort());
		} finally {
			await fx.close();
		}
	});

	test('what is edited while a save runs stays, and is not taken for saved', async ({ page }) => {
		const fx = openDb();
		try {
			const { controlId, suffix, first, second } = await openFull(page, fx);
			const other = await seedOtherGroup(fx, suffix);
			await page.reload();
			await awaitHydration(page);
			const title = page.getByTestId('translation-title-de');
			const description = page.getByTestId('translation-description-de');

			// Another field than the one saved, then the same one, which the reload writes over.
			await title.fill(`Eins ${suffix}`);
			await editDuringSave(
				page,
				() => description.fill(`Zwei ${suffix}`),
				'Beschreibung (Deutsch)'
			);
			expect((await storedTexts(fx.db, controlId)).de).toEqual([
				`Eins ${suffix}`,
				`D de ${suffix}`
			]);
			await editDuringSave(
				page,
				() => description.fill(`Drei ${suffix}`),
				'Beschreibung (Deutsch)'
			);
			await title.fill(`Vier ${suffix}`);
			await editDuringSave(page, () => title.fill(`Fünf ${suffix}`), 'Titel (Deutsch)');
			await expect(title).toBeFocused();
			await saveKeepingForm(page);
			expect((await storedTexts(fx.db, controlId)).de).toEqual([
				`Fünf ${suffix}`,
				`Drei ${suffix}`
			]);

			await page.getByTestId('control-status-planned').click();
			await editDuringSave(
				page,
				() => page.getByTestId('control-status-implemented').click(),
				'Stand'
			);
			await saveKeepingForm(page);

			const group = page.locator('select[name="groupId"]');
			const [before] = (await formValues(page)).groupId ?? [];
			await group.selectOption(other.id);
			await editDuringSave(page, () => group.selectOption(before!), 'Maßnahmengruppe');
			await saveKeepingForm(page);

			await page.getByTestId(`evidence-chip-${first}`).getByRole('button').click();
			await editDuringSave(
				page,
				async () => {
					await page.getByTestId('evidence-add').click();
					await page.getByTestId(`evidence-option-${second}`).click();
				},
				'Nachweise'
			);
			expect(await linkedEvidence(fx.db, controlId)).toEqual([]);
			await saveKeepingForm(page);

			expect(await linkedEvidence(fx.db, controlId)).toEqual([second]);

			await title.fill(`Sechs ${suffix}`);
			await editDuringSave(
				page,
				() => page.getByTestId(`evidence-chip-${second}`).getByRole('button').click(),
				'Nachweise'
			);
			await saveKeepingForm(page);
			expect(await linkedEvidence(fx.db, controlId)).toEqual([]);
			const [row] = await fx.db.select().from(control).where(eq(control.id, controlId));
			expect(row).toMatchObject({ groupId: before, status: 'implemented' });
		} finally {
			await fx.close();
		}
	});

	for (const [failure, answer] of [
		['a lost connection', (route: Route) => route.abort('connectionfailed')],
		[
			'a server error',
			(route: Route) =>
				route.fulfill({
					status: 500,
					json: { type: 'error', status: 500, error: { message: 'Internal Error' } }
				})
		],
		[
			'a proxy’s error page',
			(route: Route) =>
				route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad Gateway</h1>' })
		]
	] as const) {
		test(`${failure} keeps the editor and what was typed, and says so`, async ({ page }) => {
			const fx = openDb();
			try {
				const { controlId, suffix } = await openFull(page, fx);
				const title = page.getByTestId('translation-title-de');
				await title.fill(`Neu ${suffix}`);
				const typed = await formValues(page);
				const isSave = (url: URL) => url.href.includes('?/save');

				await page.route(isSave, answer);
				await page.getByTestId('save-bar-save').click();
				await expect(page.getByTestId('save-bar-unanswered')).toBeVisible();
				await page.unroute(isSave);

				expect(await formValues(page)).toEqual(typed);
				await expect(page.getByTestId('save-bar-changes')).toContainText('Titel (Deutsch)');

				await saveKeepingForm(page);
				expect((await storedTexts(fx.db, controlId)).de?.[0]).toBe(`Neu ${suffix}`);
			} finally {
				await fx.close();
			}
		});
	}

	test('a save without an answer is said also when the old value was typed back', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { suffix } = await openFull(page, fx);
			const title = page.getByTestId('translation-title-de');
			await title.fill(`Neu ${suffix}`);
			let fail = () => {};
			const failed = new Promise<void>((resolve) => (fail = resolve));
			await page.route(/\?\/save$/, async (route) => {
				await failed;
				await route.abort('connectionfailed');
			});
			await page.getByTestId('save-bar-save').click();
			await title.fill(`T de ${suffix}`);
			fail();
			await expect(page.getByTestId('save-bar-unanswered')).toBeVisible();
			await expect(page.getByTestId('save-bar-changes')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	test('a save after the session has ended keeps what was typed, and works once signed in', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { controlId, suffix } = await openFull(page, fx);
			await page.getByTestId('translation-title-de').fill(`Neu ${suffix}`);
			const typed = await formValues(page);
			await page.context().clearCookies();
			await page.getByTestId('save-bar-save').click();
			await expect(page.getByTestId('save-bar-signed-out')).toBeVisible();
			expect(await formValues(page)).toEqual(typed);

			const [tab] = await Promise.all([
				page.context().waitForEvent('page'),
				page.getByTestId('save-bar-sign-in').click()
			]);
			await signInAsAdmin(tab);
			await tab.close();
			await saveKeepingForm(page);
			expect((await storedTexts(fx.db, controlId)).de?.[0]).toBe(`Neu ${suffix}`);
		} finally {
			await fx.close();
		}
	});

	test('a text the server trims counts as saved, and a refused save keeps everything', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { controlId, suffix, second } = await openFull(page, fx);
			const title = page.getByTestId('translation-title-de');
			await title.fill(`  Rand ${suffix}  `);
			await page.getByTestId('translation-description-de').fill('eins\n\nzwei');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			await expect(title).toHaveValue(`Rand ${suffix}`);
			expect((await storedTexts(fx.db, controlId)).de).toEqual([`Rand ${suffix}`, 'eins\n\nzwei']);

			await page.getByTestId('control-status-planned').click();
			await page.getByTestId('evidence-add').click();
			await page.getByTestId(`evidence-option-${second}`).click();
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-title-en').fill('');
			const typed = await formValues(page);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('translation-error-en')).toBeVisible();
			expect(await formValues(page)).toEqual(typed);
			await expect(page.getByTestId('save-bar-changes')).toHaveText(/^3 /);
		} finally {
			await fx.close();
		}
	});

	test('what is typed and picked before the page has started can be saved', async ({ page }) => {
		const fx = openDb();
		try {
			const { controlId, suffix } = await openFull(page, fx);
			const start = await gotoBeforeScripts(page, `/de/admin/controls/${controlId}`);
			await page.getByTestId('translation-title-de').fill(`Früh ${suffix}`);
			await page.getByTestId('control-status-planned').click();
			await start();

			await expect(page.getByTestId('save-bar-changes')).toHaveText(
				'2 ungespeicherte Änderungen: Stand, Titel (Deutsch)'
			);
			await saveKeepingForm(page);
			expect((await storedTexts(fx.db, controlId)).de?.[0]).toBe(`Früh ${suffix}`);
		} finally {
			await fx.close();
		}
	});

	test('Enter in the document search does not save', async ({ page }) => {
		const fx = openDb();
		try {
			const { controlId, suffix } = await openFull(page, fx);
			let posts = 0;
			page.on('request', (request) => {
				if (request.method() === 'POST') posts++;
			});
			await page.getByTestId('translation-title-de').fill(`Halb ${suffix}`);
			await page.getByTestId('evidence-add').click();
			await page.getByRole('searchbox').fill(suffix);
			await page.getByRole('searchbox').press('Enter');
			await expect(page.getByRole('searchbox')).toBeVisible();
			await expect(page.getByTestId('save-bar')).toBeVisible();

			// The next save is the first POST, so the Enter before it sent none.
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(posts).toBe(1);
			expect((await storedTexts(fx.db, controlId)).de?.[0]).toBe(`Halb ${suffix}`);
		} finally {
			await fx.close();
		}
	});

	test("a link from one control's editor to another's starts afresh", async ({ page }) => {
		const fx = openDb();
		try {
			const { controlId, suffix } = await openFull(page, fx);
			await page.goBack();
			await page.getByRole('link', { name: `Maßnahme 2 ${suffix}` }).click();
			await expect(page.getByTestId('translation-title-de')).toHaveValue(`Maßnahme 2 ${suffix}`);
			await page.evaluate((path) => {
				const link = document.createElement('a');
				link.href = path;
				document.body.append(link);
				link.click();
			}, `/de/admin/controls/${controlId}`);
			await expect(page.getByTestId('translation-title-de')).toHaveValue(`T de ${suffix}`);
			await page.getByTestId('translation-title-de').fill(`Nur dies ${suffix}`);
			await expect(page.getByTestId('save-bar-changes')).toHaveText(
				'1 ungespeicherte Änderung: Titel (Deutsch)'
			);
		} finally {
			await fx.close();
		}
	});

	test('a control the portal leaves out is not called visible', async ({ page }) => {
		const fx = openDb();
		try {
			const { groupId, suffix } = await seedGroup(fx);
			const untitled = await createControl(fx.db, { slug: `leer-${suffix}`, groupId });
			await fx.db.update(control).set({ published: true }).where(eq(control.id, untitled));
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/controls');
			await expect(page.getByTestId(`control-${untitled}`)).toContainText(
				'Veröffentlicht, nicht gezeigt'
			);

			await gotoAdmin(page, `/de/admin/controls/${untitled}`);
			const sentence = page.getByTestId('publish-sentence');
			await expect(sentence).toContainText('im Portal nicht gezeigt');
			await expect(page.getByRole('link', { name: 'Im Portal ansehen' })).toHaveCount(0);

			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-title-en').fill(`Only ${suffix}`);
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern, live im Portal');
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(sentence).toContainText('im Portal nur auf Englisch gezeigt');
		} finally {
			await fx.close();
		}
	});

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
			await page
				.getByTestId('translation-title-en')
				.evaluate((field) => field.removeAttribute('maxlength'));
			await page.getByTestId('translation-title-en').fill('x'.repeat(20_001));
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('translation-too-long-en')).toBeVisible();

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
			await expect(page.getByTestId('save-bar-changes')).toBeVisible();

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

	test('a group keeps its default-language name while it holds a published control, and says why', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { groupId, groupName, ids } = await seedGroup(fx);
			await fx.db.update(control).set({ published: true }).where(eq(control.id, ids[0]!));
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/groups/${groupId}`);

			await openConfirm(page, 'remove-translation-de');
			await submitAndWait(page, 'remove-translation-de-confirm', '?/removeTranslation');

			await expect(page.getByTestId('error-group-name')).toHaveText(
				'Dieser Name bleibt, solange die Gruppe veröffentlichte Maßnahmen enthält: Ohne Namen in der Standardsprache zeigt das Portal die Gruppe und ihre Maßnahmen überall dort nicht mehr, wo die Gruppe keinen Namen in der Sprache der Besuchenden hat.'
			);
			await expect(page.getByTestId('group-name-de')).toHaveValue(groupName);
		} finally {
			await fx.close();
		}
	});

	test('a published control is not saved into a group with no name in the default language', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { groupId, controlId, suffix } = await openFull(page, fx);
			const other = await createControlGroup(fx.db, { slug: `unnamed-${suffix}` });
			fx.groups.push(other);
			await setControlGroupTranslation(fx.db, other, 'en', {
				name: `Unnamed ${suffix}`,
				description: null
			});
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);

			await page.locator('select[name="groupId"]').selectOption(other);
			await submitAndWait(page, 'save-bar-save', '?/save');

			await expect(page.getByTestId('error-control-group')).toContainText(
				'Eine veröffentlichte Maßnahme braucht eine Gruppe mit einem Namen in der Standardsprache'
			);
			const [row] = await fx.db.select().from(control).where(eq(control.id, controlId));
			expect(row).toMatchObject({ groupId, published: true });
		} finally {
			await fx.close();
		}
	});

	test('a draft in a group with no name in the default language cannot be published, and says why', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { groupId, ids } = await seedGroup(fx);
			await fx.db
				.update(controlGroupTranslation)
				.set({ locale: 'en' })
				.where(eq(controlGroupTranslation.groupId, groupId));
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${ids[0]}`);

			await expect(page.getByTestId('publish-toggle')).toBeDisabled();
			await expect(page.getByTestId('publish-blocked')).toContainText(
				'Eine veröffentlichte Maßnahme braucht eine Gruppe mit einem Namen in der Standardsprache'
			);
		} finally {
			await fx.close();
		}
	});

	test('a group named only in another language keeps that name, and says why on its tab', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { groupId, groupName, ids } = await seedGroup(fx);
			await fx.db
				.update(controlGroupTranslation)
				.set({ locale: 'en' })
				.where(eq(controlGroupTranslation.groupId, groupId));
			await fx.db.update(control).set({ published: true }).where(eq(control.id, ids[0]!));
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/groups/${groupId}`);

			await page.getByTestId('locale-tab-en').click();
			await openConfirm(page, 'remove-translation-en');
			await submitAndWait(page, 'remove-translation-en-confirm', '?/removeTranslation');

			await expect(page.locator('#locale-pane-en').getByTestId('error-group-name')).toContainText(
				'Dieser Name bleibt, solange die Gruppe veröffentlichte Maßnahmen enthält'
			);
			await expect(page.getByTestId('group-name-en')).toHaveValue(groupName);
		} finally {
			await fx.close();
		}
	});

	test('a translation is removed from its language tab once confirmed, beside an unsaved edit', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			const controlId = ids[0]!;
			await setControlTranslation(fx.db, controlId, 'en', {
				title: `Gone ${suffix}`,
				description: 'About to go'
			});
			const stored = () =>
				fx.db
					.select({ locale: controlTranslation.locale, title: controlTranslation.title })
					.from(controlTranslation)
					.where(eq(controlTranslation.controlId, controlId))
					.orderBy(controlTranslation.locale);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);

			await page.getByTestId('translation-title-de').fill(`Getippt ${suffix}`);
			await page.getByTestId('locale-tab-en').click();
			expect(await openConfirm(page, 'remove-translation-en')).toBe(
				`Den Text von „Maßnahme 1 ${suffix}“ auf Englisch entfernen? Wo das Portal ihn zeigt, lesen Besuchende dieser Sprache dann den Text einer anderen Sprache, oder keinen, wenn es keinen Ersatz gibt. Das lässt sich nicht rückgängig machen.`
			);
			expect(await stored()).toHaveLength(2);

			await submitAndWait(page, 'remove-translation-en-confirm', '?/removeTranslation');
			await expect(page.getByTestId('locale-tab-en')).toContainText('leer');
			await expect(page.locator('main h1')).toBeFocused();
			await expect(page.getByTestId('translation-title-en')).toHaveValue('');
			await expect(page.getByTestId('translation-description-en')).toHaveValue('');
			expect(await stored()).toEqual([{ locale: 'de', title: `Maßnahme 1 ${suffix}` }]);
			const events = await fx.db
				.select({ meta: auditEvent.meta })
				.from(auditEvent)
				.where(
					and(
						eq(auditEvent.subjectId, controlId),
						eq(auditEvent.action, 'control.translation_removed')
					)
				);
			expect(events).toEqual([{ meta: { name: `Maßnahme 1 ${suffix}`, locales: ['en'] } }]);

			await expect(page.getByTestId('translation-title-de')).toHaveValue(`Getippt ${suffix}`);
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			expect(await stored()).toEqual([{ locale: 'de', title: `Getippt ${suffix}` }]);
		} finally {
			await fx.close();
		}
	});

	test('a text that fills its field with line breaks is saved', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids } = await seedGroup(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${ids[0]}`);
			const text = `${'Zeile\n'.repeat(3_333)}xx`;
			// Not `fill`: Chromium takes seconds to type this many lines.
			await page.getByTestId('translation-description-de').evaluate((field, value) => {
				(field as HTMLTextAreaElement).value = value;
				field.dispatchEvent(new Event('input', { bubbles: true }));
			}, text);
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

	test('what is picked while the control is being published stays picked', async ({ page }) => {
		const fx = openDb();
		try {
			const { controlId } = await openFull(page, fx);
			const release = await holdPost(page, '?/setPublished');
			await page.getByTestId('publish-toggle').click();
			await page.getByTestId('control-status-planned').click();
			await release();

			await expect(page.getByTestId('save-bar-changes')).toHaveText(/^1 [^:]+: Stand$/);
			await saveKeepingForm(page);
			const [row] = await fx.db.select().from(control).where(eq(control.id, controlId));
			expect(row?.status).toBe('planned');
		} finally {
			await fx.close();
		}
	});

	test('a text stored with Windows line breaks opens without a change', async ({ page }) => {
		const fx = openDb();
		try {
			const { controlId } = await openFull(page, fx);
			await fx.db
				.update(controlTranslation)
				.set({ description: 'eins\r\nzwei' })
				.where(eq(controlTranslation.controlId, controlId));
			await page.reload();
			await awaitHydration(page);
			await expect(page.getByTestId('translation-description-de')).toHaveValue('eins\nzwei');
			await expect(page.getByTestId('publish-toggle')).toBeEnabled();
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	test('a save is announced, and leaves the focus in the editor', async ({ page }) => {
		const fx = openDb();
		try {
			const { suffix } = await openFull(page, fx);
			await page.getByTestId('translation-title-de').fill(`Neu ${suffix}`);
			await page.getByTestId('save-bar-save').press('Enter');
			await expect(page.getByTestId('admin-announcement')).toHaveText('Gespeichert.');
			await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
		} finally {
			await fx.close();
		}
	});

	test('leaving during a save asks, and whoever leaves is not taken back', async ({ page }) => {
		const fx = openDb();
		try {
			const { controlId, suffix } = await openFull(page, fx);
			const documents = page
				.getByRole('navigation', { name: 'Verwaltung' })
				.getByRole('link', { name: 'Dokumente', exact: true });
			const questions: string[] = [];
			let leave = false;
			page.on('dialog', (dialog) => {
				questions.push(dialog.message());
				void (leave ? dialog.accept() : dialog.dismiss());
			});

			await page.getByTestId('translation-title-de').fill(`Neu ${suffix}`);
			let release = await holdPost(page, '?/save');
			await page.getByTestId('save-bar-save').click();
			await documents.click();
			await expect.poll(() => questions.length).toBe(1);
			expect(questions[0]).toContain('werden noch gespeichert');
			await expect(page).toHaveURL(new RegExp(`${controlId}$`));

			leave = true;
			await documents.click();
			await expect(page).toHaveURL(/\/de\/admin\/documents$/);
			await release();
			await expect
				.poll(async () => (await storedTexts(fx.db, controlId)).de?.[0])
				.toBe(`Neu ${suffix}`);
			await expect(page).toHaveURL(/\/de\/admin\/documents$/);

			// Refused: it must not take the person back either.
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);
			await page.getByTestId('translation-title-de').fill('');
			release = await holdPost(page, '?/save');
			await page.getByTestId('save-bar-save').click();
			await documents.click();
			await expect(page).toHaveURL(/\/de\/admin\/documents$/);
			await release();
			await expect(page).toHaveURL(/\/de\/admin\/documents$/);
			expect((await storedTexts(fx.db, controlId)).de?.[0]).toBe(`Neu ${suffix}`);
		} finally {
			await fx.close();
		}
	});

	test('what is typed while a save reloads the page stays', async ({ page }) => {
		const fx = openDb();
		try {
			const { controlId, suffix } = await openFull(page, fx);
			const title = page.getByTestId('translation-title-de');
			await title.fill(`Eins ${suffix}`);
			const loading = page.waitForRequest('**/__data.json*');
			const release = await holdPost(page, '__data.json');
			await page.getByTestId('save-bar-save').click();
			await loading;
			await title.fill(`Zwei ${suffix}`);
			await release();
			await expect(title).toHaveValue(`Zwei ${suffix}`);
			await expect(page.getByTestId('save-bar-changes')).toContainText('Titel (Deutsch)');
			await saveKeepingForm(page);
			expect((await storedTexts(fx.db, controlId)).de?.[0]).toBe(`Zwei ${suffix}`);
		} finally {
			await fx.close();
		}
	});

	test('a field saved elsewhere while it is being changed is said to be, and keeps the change', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { controlId, suffix } = await openFull(page, fx);
			const title = page.getByTestId('translation-title-de');
			const release = await holdPost(page, '__data.json');
			const loading = page.waitForRequest('**/__data.json*');
			await page.getByTestId('publish-toggle').click();
			await loading;
			await title.fill(`Mein ${suffix}`);
			await setControlTranslation(fx.db, controlId, 'de', {
				title: `Anderer ${suffix}`,
				description: `D de ${suffix}`
			});
			await release();
			await expect(page.getByTestId('save-bar-overtaken')).toBeVisible();
			await expect(title).toHaveValue(`Mein ${suffix}`);
			await title.fill(`Anderer ${suffix}`);
			await expect(page.getByTestId('save-bar')).toHaveCount(0);
			await title.fill(`Mein ${suffix}`);
			await expect(page.getByTestId('save-bar')).toBeVisible();
			await expect(page.getByTestId('save-bar-overtaken')).toHaveCount(0);
			await saveKeepingForm(page);
			expect((await storedTexts(fx.db, controlId)).de?.[0]).toBe(`Mein ${suffix}`);
		} finally {
			await fx.close();
		}
	});

	test('evidence is linked and unlinked from the picker', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			const { first, second } = await seedDocuments(fx, suffix);
			const controlId = ids[0]!;
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);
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

			await add.click();
			await expect(page.getByRole('searchbox')).toBeFocused();
			await page.keyboard.press('Escape');
			await expect(page.getByRole('searchbox')).toBeHidden();
			await expect(add).toBeFocused();

			await add.click();
			await page.getByTestId(`evidence-option-${first}`).click();
			// Narrowed to this test's documents: the picker lists the whole shared database.
			await add.click();
			await page.getByRole('searchbox').fill(suffix);
			await expect(page.getByTestId('evidence-none-left')).toHaveText(
				`Keine Treffer für ${suffix}`
			);
			await page.keyboard.press('Escape');

			await submitAndWait(page, 'save-bar-save', '?/save');
			expect((await linkedEvidence(fx.db, controlId)).sort()).toEqual([first, second].sort());

			await gotoAdmin(page, `/de/admin/controls/${controlId}`);
			await page.getByTestId('translation-title-de').fill(`Mit Nachweis ${suffix}`);
			await expect(page.getByTestId('save-bar-changes')).toHaveText(
				'1 ungespeicherte Änderung: Titel (Deutsch)'
			);
			await page.getByTestId('save-bar-discard').click();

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

	test('a save pressed before the page has started keeps the evidence', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			const { first } = await seedDocuments(fx, suffix);
			const controlId = ids[0]!;
			await fx.db.insert(controlEvidence).values({ controlId, documentId: first });
			await signInAsAdmin(page);

			// Scripting is on but no app chunk arrives: the page stays as the server drew it.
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

	test('evidence is linked through the select', async ({ page }) => {
		const fx = openDb();
		try {
			const { ids, suffix } = await seedGroup(fx);
			const { first, second } = await seedDocuments(fx, suffix);
			const controlId = ids[0]!;
			await fx.db.insert(controlEvidence).values({ controlId, documentId: first });
			await signInAsAdmin(page);
			await page.goto(`/de/admin/controls/${controlId}`);

			// Short on purpose: with scripts, the bar is held back for a while.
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
