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
	// Renamed: the browser callbacks in this file read the page's `document`.
	document as documentTable,
	documentCategory
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait } from '../helpers/admin';

type Db = ReturnType<typeof createDb>['db'];

/**
 * One group of three controls, named in German, in a database shared with
 * every other `app` spec: each test asserts inside its own group's section,
 * so the groups other files leave behind never enter an assertion.
 */
async function seedGroup(db: Db) {
	const suffix = randomUUID().slice(0, 8);
	const groupId = await createControlGroup(db, { slug: `order-${suffix}` });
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

// A connection per test, closed in the test's own `finally`: one shared from
// `beforeAll` is closed by `afterAll` while a timed-out test's cleanup still
// needs it, and the group it seeded is then left behind.
function openDb() {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	return createDb(databaseUrl);
}

test.describe('controls list', () => {
	test('controls are listed by group, with names, and reordered from the keyboard', async ({
		page
	}) => {
		const { db, close } = openDb();
		const { groupId, groupName, ids } = await seedGroup(db);
		try {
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
			await removeGroup(db, groupId);
			await close();
		}
	});

	test('a control is reordered by dragging', async ({ page }) => {
		const { db, close } = openDb();
		const { groupId, ids } = await seedGroup(db);
		// The list is the first console page that drags: a library that wrote a
		// style attribute or injected a stylesheet would be refused by
		// `style-src 'self'`, and the drag would still appear to work. Only what
		// the drag adds is asserted: every console page already reports two on
		// load (`app.html`'s `style="display: contents"` wrapper, and one from
		// hydration), which are not this list's.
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
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/controls');
			const before = await violations();

			await moved(page, () =>
				page.getByTestId(`control-handle-${ids[0]}`).dragTo(page.getByTestId(`control-${ids[1]}`))
			);
			expect(await violations()).toEqual(before);

			await gotoAdmin(page, '/de/admin/controls');
			expect(await orderIn(page, groupId)).toEqual([ids[1], ids[0], ids[2]]);
		} finally {
			await removeGroup(db, groupId);
			await close();
		}
	});

	test('a stale reorder is refused', async ({ page }) => {
		const { db, close } = openDb();
		const { groupId, ids, suffix } = await seedGroup(db);
		try {
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/controls');

			// Somebody else adds a control to the group after the page loaded, so
			// the order the page submits no longer names every control in it.
			await createControl(db, { slug: `order-${suffix}-4`, groupId, position: 3 });

			await page.getByTestId(`control-menu-${ids[2]}`).click();
			await page.getByTestId(`control-${ids[2]}`).getByTestId('move-up').click();

			await expect(page.getByTestId('reorder-refused')).toBeVisible();
		} finally {
			await removeGroup(db, groupId);
			await close();
		}
	});
});

test.describe('controls editor', () => {
	/** A second group to move a control into, named in German as the select shows it. */
	async function seedOtherGroup(db: Db, suffix: string) {
		const id = await createControlGroup(db, { slug: `other-${suffix}` });
		const name = `Andere ${suffix}`;
		await setControlGroupTranslation(db, id, 'de', { name, description: null });
		return { id, name };
	}

	test('one save writes the group and both languages', async ({ page }) => {
		const { db, close } = openDb();
		const { groupId, ids, suffix } = await seedGroup(db);
		const other = await seedOtherGroup(db, suffix);
		const controlId = ids[0]!;
		try {
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);

			await page.getByTestId('translation-title-de').fill(`Neu ${suffix}`);
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-title-en').fill(`New ${suffix}`);
			await page.locator('select[name="groupId"]').selectOption({ label: other.name });
			await submitAndWait(page, 'save-bar-save', '?/save');

			await gotoAdmin(page, `/de/admin/controls/${controlId}`);
			await expect(page.getByTestId('translation-title-de')).toHaveValue(`Neu ${suffix}`);
			await expect(page.getByTestId('translation-title-en')).toHaveValue(`New ${suffix}`);
			await expect(page.locator('select[name="groupId"]')).toHaveValue(other.id);

			const events = await db
				.select({ action: auditEvent.action })
				.from(auditEvent)
				.where(and(eq(auditEvent.subjectType, 'control'), eq(auditEvent.subjectId, controlId)));
			expect(events.map((event) => event.action)).toEqual(
				expect.arrayContaining(['control.updated', 'control.translation.updated'])
			);
		} finally {
			await removeGroup(db, other.id);
			await removeGroup(db, groupId);
			await close();
		}
	});

	// The English title is the second step; past the operation's bound it is
	// refused, and the group the first step already wrote must roll back with it.
	test('a refused save writes nothing', async ({ page }) => {
		const { db, close } = openDb();
		const { groupId, ids, suffix } = await seedGroup(db);
		const other = await seedOtherGroup(db, suffix);
		const controlId = ids[0]!;
		try {
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);

			await page.locator('select[name="groupId"]').selectOption({ label: other.name });
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('translation-title-en').fill('x'.repeat(20_001));
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('translation-too-long-en')).toBeVisible();

			// The form is still dirty, so leaving asks; the answer is to leave.
			page.once('dialog', (dialog) => dialog.accept());
			await page.reload();
			await expect(page.locator('select[name="groupId"]')).toHaveValue(groupId);
			const [row] = await db
				.select({ groupId: control.groupId })
				.from(control)
				.where(eq(control.id, controlId));
			expect(row?.groupId).toBe(groupId);
		} finally {
			await removeGroup(db, other.id);
			await removeGroup(db, groupId);
			await close();
		}
	});

	test('the rail says what saving does', async ({ page }) => {
		const { db, close } = openDb();
		const { groupId, ids, suffix } = await seedGroup(db);
		try {
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${ids[0]}`);

			await expect(page.getByTestId('publish-sentence')).toHaveText(
				'Nicht veröffentlicht. Nur hier in der Konsole sichtbar.'
			);
			await submitAndWait(page, 'publish-toggle', '?/setPublished');
			await expect(page.getByTestId('publish-sentence')).toHaveText(
				'Im Portal sichtbar. Was Sie speichern, sehen Besuchende sofort.'
			);

			await page.getByTestId('translation-title-de').fill(`Live ${suffix}`);
			await expect(page.getByTestId('save-bar-save')).toHaveText('Speichern, sofort im Portal');
		} finally {
			await removeGroup(db, groupId);
			await close();
		}
	});

	test('publishing waits for unsaved changes', async ({ page }) => {
		const { db, close } = openDb();
		const { groupId, ids, suffix } = await seedGroup(db);
		try {
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${ids[0]}`);

			await page.getByTestId('translation-title-de').fill(`Entwurf ${suffix}`);
			await expect(page.getByTestId('publish-toggle')).toBeDisabled();
			await expect(
				page.getByText('Speichern oder verwerfen Sie zuerst Ihre Änderungen.')
			).toBeVisible();
		} finally {
			await removeGroup(db, groupId);
			await close();
		}
	});

	test('leaving with unsaved changes asks', async ({ page }) => {
		const { db, close } = openDb();
		const { groupId, ids, suffix } = await seedGroup(db);
		try {
			await signInAsAdmin(page);
			const path = `/de/admin/controls/${ids[0]}`;
			await gotoAdmin(page, path);
			const documents = page.getByRole('navigation', { name: 'Verwaltung' }).getByRole('link', {
				name: 'Dokumente',
				exact: true
			});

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
			await removeGroup(db, groupId);
			await close();
		}
	});

	// The picker changes the form by script; the save bar must still see it.
	test('evidence is linked and unlinked from the picker', async ({ page }) => {
		const { db, close } = openDb();
		const { groupId, ids, suffix } = await seedGroup(db);
		const categoryId = await createCategory(db, { slug: `evidence-${suffix}` });
		const first = await createDocument(db, { slug: `evidence-a-${suffix}`, categoryId });
		const second = await createDocument(db, { slug: `evidence-b-${suffix}`, categoryId });
		const controlId = ids[0]!;
		const linked = async () =>
			(
				await db
					.select({ documentId: controlEvidence.documentId })
					.from(controlEvidence)
					.where(eq(controlEvidence.controlId, controlId))
			).map((row) => row.documentId);
		try {
			await signInAsAdmin(page);
			await gotoAdmin(page, `/de/admin/controls/${controlId}`);

			await page.getByTestId('evidence-add').click();
			await page.getByRole('searchbox').fill(`evidence-b-${suffix}`);
			await expect(page.getByTestId(`evidence-option-${first}`)).toHaveCount(0);
			await page.getByTestId(`evidence-option-${second}`).click();
			await expect(page.getByTestId(`evidence-chip-${second}`)).toBeVisible();
			await expect(page.getByTestId('save-bar-changes')).toContainText('Nachweise');
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await linked()).toEqual([second]);

			await page.getByTestId(`evidence-chip-${second}`).getByRole('button').click();
			await submitAndWait(page, 'save-bar-save', '?/save');
			expect(await linked()).toEqual([]);
		} finally {
			await removeGroup(db, groupId);
			await db.delete(documentTable).where(eq(documentTable.categoryId, categoryId));
			await db.delete(documentCategory).where(eq(documentCategory.id, categoryId));
			await close();
		}
	});

	test('the address is folded away and warns once published', async ({ page }) => {
		const { db, close } = openDb();
		const { groupId, ids } = await seedGroup(db);
		await db.update(control).set({ published: true }).where(eq(control.id, ids[1]!));
		try {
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
			await removeGroup(db, groupId);
			await close();
		}
	});
});
