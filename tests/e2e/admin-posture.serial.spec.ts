import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import {
	createPosture,
	setPostureTranslation,
	updatePosture
} from '../../src/lib/server/content/posture';
import { createDb } from '../../src/lib/server/db';
import { postureStatement } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

// Serial: published statements count against the home page's six, table-wide.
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

async function seed(
	{ db, ids }: Fixture,
	shown: number,
	hidden: number,
	text: Record<string, { label: string; statement: string }> | null = null
) {
	const suffix = randomUUID().slice(0, 8);
	const rows: { id: string; label: string }[] = [];
	for (let n = 0; n < shown + hidden; n++) {
		const label = `Aussage ${n + 1} ${suffix}`;
		const id = await createPosture(db, { slug: `order-${suffix}-${n + 1}` });
		ids.push(id);
		for (const [locale, values] of Object.entries(
			text ?? { de: { label, statement: `Satz ${n + 1}` } }
		)) {
			await setPostureTranslation(db, id, locale, values);
		}
		if (n < shown) await updatePosture(db, id, { published: true, last: true });
		rows.push({ id, label });
	}
	return { suffix, rows, own: rows.map((row) => row.id) };
}

async function orderIn(page: Page, section: 'shown' | 'hidden', own: string[]) {
	const testIds = await page
		.getByTestId(`posture-section-${section}`)
		.locator('tr[data-testid^="posture-"]')
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid') ?? ''));
	return testIds.map((testId) => testId.replace(/^posture-/, '')).filter((id) => own.includes(id));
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

async function published(fx: Fixture, ids: string[]) {
	const rows = await fx.db
		.select({ id: postureStatement.id, published: postureStatement.published })
		.from(postureStatement)
		.where(inArray(postureStatement.id, ids));
	return Object.fromEntries(rows.map((row) => [row.id, row.published]));
}

test.describe('posture list', () => {
	test('the home page’s statements are reordered and withdrawn from the keyboard, and published from the menu', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { rows, own } = await seed(fx, 2, 1);
			const [a, b, c] = own as [string, string, string];
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/posture');

			await expect(page.getByTestId('posture-section-shown')).toContainText('Im Portal');
			await expect(page.getByTestId(`posture-${a}`)).toContainText(rows[0]!.label);
			expect(await orderIn(page, 'shown', own)).toEqual([a, b]);
			expect(await orderIn(page, 'hidden', own)).toEqual([c]);

			await page.getByTestId(`posture-handle-${b}`).focus();
			await moved(page, () => page.keyboard.press('Alt+ArrowUp'));
			expect(await orderIn(page, 'shown', own)).toEqual([b, a]);

			await page.getByTestId(`posture-handle-${a}`).focus();
			await moved(page, () => page.keyboard.press('Alt+ArrowDown'));
			await gotoAdmin(page, '/de/admin/posture');
			expect(await orderIn(page, 'shown', own)).toEqual([b]);
			expect(await orderIn(page, 'hidden', own)).toEqual([a, c]);
			expect(await published(fx, own)).toEqual({ [a]: false, [b]: true, [c]: false });

			await page.getByTestId(`posture-menu-${c}`).click();
			await moved(page, () =>
				page.getByTestId(`posture-${c}`).getByTestId('move-into-shown').click()
			);
			await gotoAdmin(page, '/de/admin/posture');
			expect(await orderIn(page, 'shown', own)).toEqual([b, c]);
			await expect(page.getByTestId(`posture-${c}`)).toContainText('Veröffentlicht');
		} finally {
			await fx.close();
		}
	});

	test('dragging into “Im Portal” publishes, and out of it withdraws', async ({ page }) => {
		const fx = openDb();
		try {
			const { own } = await seed(fx, 1, 2);
			const [a, b, c] = own as [string, string, string];
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/posture');

			await moved(page, () =>
				page.getByTestId(`posture-handle-${b}`).dragTo(page.getByTestId(`posture-${a}`))
			);
			await gotoAdmin(page, '/de/admin/posture');
			expect((await orderIn(page, 'shown', own)).sort()).toEqual([a, b].sort());
			expect(await published(fx, own)).toEqual({ [a]: true, [b]: true, [c]: false });

			await moved(page, () =>
				page.getByTestId(`posture-handle-${a}`).dragTo(page.getByTestId(`posture-${c}`))
			);
			await gotoAdmin(page, '/de/admin/posture');
			expect(await orderIn(page, 'shown', own)).toEqual([b]);
			expect(await published(fx, own)).toEqual({ [a]: false, [b]: true, [c]: false });
		} finally {
			await fx.close();
		}
	});

	test('a statement dragged between the sections lands where it is dropped', async ({ page }) => {
		const fx = openDb();
		try {
			const { rows, own } = await seed(fx, 2, 2);
			const [a, b, c, d] = own as [string, string, string, string];
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/posture');
			const drag = async (id: string, target: string, edge: 'top' | 'bottom') => {
				const row = page.getByTestId(target);
				const { height } = (await row.boundingBox())!;
				await moved(page, () =>
					page.getByTestId(`posture-handle-${id}`).dragTo(row, {
						targetPosition: { x: 40, y: edge === 'top' ? 4 : height - 4 }
					})
				);
			};

			await drag(c, `posture-${b}`, 'top');
			expect(await orderIn(page, 'shown', own)).toEqual([a, c, b]);
			await expect(page.getByTestId('posture-announcement')).toHaveText(
				new RegExp(`^${rows[2]!.label} ist jetzt in „Im Portal“ an Position \\d von \\d\\.$`)
			);
			await drag(d, `posture-${b}`, 'bottom');
			expect(await orderIn(page, 'shown', own)).toEqual([a, c, b, d]);
			await drag(a, `posture-${b}`, 'bottom');
			expect(await orderIn(page, 'shown', own)).toEqual([c, b, a, d]);

			await gotoAdmin(page, '/de/admin/posture');
			expect(await orderIn(page, 'shown', own)).toEqual([c, b, a, d]);
			expect(Object.values(await published(fx, own))).toEqual([true, true, true, true]);
		} finally {
			await fx.close();
		}
	});

	test('an empty section takes a statement, by dragging and from the menu', async ({ page }) => {
		const fx = openDb();
		try {
			const { own } = await seed(fx, 0, 1);
			const only = own[0]!;
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/posture');
			const empty = page.getByTestId('posture-section-shown-empty');
			await expect(empty).toHaveText('Die Startseite zeigt keine Aussage.');

			await moved(page, () => page.getByTestId(`posture-handle-${only}`).dragTo(empty));
			await expect(empty).toHaveCount(0);
			expect(await published(fx, own)).toEqual({ [only]: true });

			await page.getByTestId(`posture-menu-${only}`).click();
			await moved(page, () =>
				page.getByTestId(`posture-${only}`).getByTestId('move-into-hidden').click()
			);
			await expect(empty).toBeVisible();
			await expect(page.getByTestId(`posture-handle-${only}`)).toBeFocused();
			expect(await published(fx, own)).toEqual({ [only]: false });

			await moved(page, () => page.keyboard.press('Alt+ArrowUp'));
			expect(await published(fx, own)).toEqual({ [only]: true });
		} finally {
			await fx.close();
		}
	});

	test('a full “Im Portal” refuses another statement and says why', async ({ page }) => {
		const fx = openDb();
		try {
			// Statements other files left published count toward the six.
			const shownBefore = await fx.db.$count(
				postureStatement,
				eq(postureStatement.published, true)
			);
			const { own } = await seed(fx, 6 - shownBefore, 1);
			const extra = own.at(-1)!;
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/posture');

			await expect(page.getByTestId('posture-section-shown')).toContainText('Im Portal (6 von 6)');
			await page.getByTestId(`posture-menu-${extra}`).click();
			const into = page.getByTestId(`posture-${extra}`).getByTestId('move-into-shown');
			await expect(into).toBeDisabled();
			await expect(
				page.getByTestId(`posture-${extra}`).getByTestId('move-into-shown-full')
			).toHaveText('Im Portal sind alle 6 Plätze belegt. Nehmen Sie erst eine Aussage heraus.');
			await page.keyboard.press('Escape');

			const firstShown = own[0]!;
			await page
				.getByTestId(`posture-handle-${extra}`)
				.dragTo(page.getByTestId(`posture-${firstShown}`));
			await expect(page.getByTestId('posture-full')).toHaveText(
				'Im Portal sind alle 6 Plätze belegt. Nehmen Sie erst eine Aussage heraus.'
			);
			expect((await published(fx, [extra]))[extra]).toBe(false);

			// A live region is read only when its text changes.
			const announced = page.getByTestId('posture-announcement');
			const before = await announced.evaluate((node) => node.textContent);
			await page
				.getByTestId(`posture-handle-${extra}`)
				.dragTo(page.getByTestId(`posture-${firstShown}`));
			await expect.poll(() => announced.evaluate((node) => node.textContent)).not.toBe(before);

			await gotoAdmin(page, `/de/admin/posture/${extra}`);
			await expect(page.getByTestId('publish-toggle')).toBeDisabled();
			await expect(page.getByTestId('publish-blocked')).toHaveText(
				'Auf der Startseite sind alle 6 Plätze belegt. Nehmen Sie in der Liste erst eine Aussage heraus.'
			);
		} finally {
			await fx.close();
		}
	});

	test('a stale arrangement is refused', async ({ page }) => {
		const fx = openDb();
		try {
			const { suffix, own } = await seed(fx, 0, 2);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/posture');

			fx.ids.push(await createPosture(fx.db, { slug: `order-${suffix}-late` }));

			await page.getByTestId(`posture-menu-${own[1]}`).click();
			await page.getByTestId(`posture-${own[1]}`).getByTestId('move-up').click();
			await expect(page.getByTestId('reorder-refused')).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('a statement missing a language says what that does on the home page', async ({ page }) => {
		const fx = openDb();
		try {
			const english = await seed(fx, 1, 0, { en: { label: 'Hosting', statement: 'EU only.' } });
			const german = await seed(fx, 1, 0);
			const draft = await seed(fx, 0, 1);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/posture');

			await expect(page.getByTestId(`posture-missing-${english.own[0]}`)).toHaveText(
				'Kein Text auf Deutsch: wird dort nicht gezeigt'
			);
			await expect(page.getByTestId(`posture-${english.own[0]}`)).toContainText('Veröffentlicht');
			await expect(page.getByTestId(`posture-missing-${german.own[0]}`)).toHaveText(
				'Kein Text auf Englisch: dort steht der Text auf Deutsch'
			);
			await expect(page.getByTestId(`posture-missing-${draft.own[0]}`)).toHaveText(
				'Kein Text auf Englisch'
			);
			await expect(page.getByTestId(`posture-${draft.own[0]}`)).toContainText('Entwurf');

			await page.getByTestId('posture-search').fill('Hosting');
			await expect(page.getByTestId(`posture-${german.own[0]}`)).toHaveCount(0);
			await expect(page.getByTestId(`posture-handle-${english.own[0]}`)).toBeDisabled();
			await expect(page.getByText('Zum Ordnen Filter zurücksetzen.')).toBeVisible();
		} finally {
			await fx.close();
		}
	});
});
