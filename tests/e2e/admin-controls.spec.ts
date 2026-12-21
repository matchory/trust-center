import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import {
	createControl,
	createControlGroup,
	setControlGroupTranslation,
	setControlTranslation
} from '../../src/lib/server/content/controls';
import { createDb } from '../../src/lib/server/db';
import { control, controlGroup } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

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
