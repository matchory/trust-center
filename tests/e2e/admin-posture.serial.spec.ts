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

/**
 * The posture list: "Im Portal" with six places, then "Nicht gezeigt".
 * Serial, because both sections are the whole table's and published counts
 * against the home page's six: a statement another worker published
 * mid-test would fill a place or make every move here a stale one. Each test
 * asserts on its own rows, in their order relative to each other, and
 * removes them in `finally`.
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

/**
 * Statements at the end of their sections, in order: `shown` published (each
 * appended to the home page, as a publish does), the rest not. German text
 * unless `text` says otherwise.
 */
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

/** A section's rows as their ids, in the order on screen, narrowed to `own`. */
async function orderIn(page: Page, section: 'shown' | 'hidden', own: string[]) {
	const testIds = await page
		.getByTestId(`posture-section-${section}`)
		.locator('tr[data-testid^="posture-"]')
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid') ?? ''));
	return testIds.map((testId) => testId.replace(/^posture-/, '')).filter((id) => own.includes(id));
}

/** A move submits the list's form; wait for its answer and the data reload after it. */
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

			// ⌥↑ on b: it comes before a on the home page.
			await page.getByTestId(`posture-handle-${b}`).focus();
			await moved(page, () => page.keyboard.press('Alt+ArrowUp'));
			expect(await orderIn(page, 'shown', own)).toEqual([b, a]);

			// ⌥↓ on the home page's last row crosses into "Nicht gezeigt": withdrawn.
			await page.getByTestId(`posture-handle-${a}`).focus();
			await moved(page, () => page.keyboard.press('Alt+ArrowDown'));
			await gotoAdmin(page, '/de/admin/posture');
			expect(await orderIn(page, 'shown', own)).toEqual([b]);
			expect(await orderIn(page, 'hidden', own)).toEqual([a, c]);
			expect(await published(fx, own)).toEqual({ [a]: false, [b]: true, [c]: false });

			// The row menu puts c on the home page, after b.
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

			// b onto a's row: it joins the home page beside a.
			await moved(page, () =>
				page.getByTestId(`posture-handle-${b}`).dragTo(page.getByTestId(`posture-${a}`))
			);
			await gotoAdmin(page, '/de/admin/posture');
			expect((await orderIn(page, 'shown', own)).sort()).toEqual([a, b].sort());
			expect(await published(fx, own)).toEqual({ [a]: true, [b]: true, [c]: false });

			// a onto c's row: it leaves the home page.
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

	test('a full “Im Portal” refuses another statement and says why', async ({ page }) => {
		const fx = openDb();
		try {
			// Whatever another file left published counts too: the six are the table's.
			const shownBefore = await fx.db.$count(
				postureStatement,
				eq(postureStatement.published, true)
			);
			const { own } = await seed(fx, 6 - shownBefore, 1);
			const extra = own.at(-1)!;
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/posture');

			await expect(page.getByTestId('posture-section-shown')).toContainText('Im Portal (6 von 6)');
			// The menu offers the move but turns it off, saying why.
			await page.getByTestId(`posture-menu-${extra}`).click();
			const into = page.getByTestId(`posture-${extra}`).getByTestId('move-into-shown');
			await expect(into).toBeDisabled();
			await expect(
				page.getByTestId(`posture-${extra}`).getByTestId('move-into-shown-full')
			).toHaveText('Im Portal sind alle 6 Plätze belegt. Nehmen Sie erst eine Aussage heraus.');
			await page.keyboard.press('Escape');

			// A drag onto the home page is refused, and the refusal arrives.
			const firstShown = own[0]!;
			await page
				.getByTestId(`posture-handle-${extra}`)
				.dragTo(page.getByTestId(`posture-${firstShown}`));
			await expect(page.getByTestId('posture-full')).toHaveText(
				'Im Portal sind alle 6 Plätze belegt. Nehmen Sie erst eine Aussage heraus.'
			);
			expect((await published(fx, [extra]))[extra]).toBe(false);

			// Refused again, it is announced again: a live region is read only when
			// its text changes.
			const announced = page.locator('p.sr-only[aria-live="polite"]').filter({ hasText: 'alle 6' });
			const before = await announced.evaluate((node) => node.textContent);
			await page
				.getByTestId(`posture-handle-${extra}`)
				.dragTo(page.getByTestId(`posture-${firstShown}`));
			await expect.poll(() => announced.evaluate((node) => node.textContent)).not.toBe(before);

			// The editor says the same before its publish is pressed.
			await gotoAdmin(page, `/de/admin/posture/${extra}`);
			await expect(page.getByTestId('publish-toggle')).toBeDisabled();
			await expect(page.getByTestId('publish-blocked')).toHaveText(
				'Die Startseite zeigt schon 6 Aussagen. Nehmen Sie in der Liste erst eine heraus.'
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

			// Somebody else adds a statement after the page loaded, so the
			// arrangement the page submits no longer names every statement.
			fx.ids.push(await createPosture(fx.db, { slug: `order-${suffix}-late` }));

			await page.getByTestId(`posture-menu-${own[1]}`).click();
			await page.getByTestId(`posture-${own[1]}`).getByTestId('move-up').click();
			await expect(page.getByTestId('reorder-refused')).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	// A statement with no text in a language is skipped there and takes no
	// place: the list says so, by language, and the chip reads true.
	test('a statement missing a language says what that does on the home page', async ({ page }) => {
		const fx = openDb();
		try {
			const english = await seed(fx, 1, 0, { en: { label: 'Hosting', statement: 'EU only.' } });
			const german = await seed(fx, 1, 0);
			const draft = await seed(fx, 0, 1);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/posture');

			await expect(page.getByTestId(`posture-missing-${english.own[0]}`)).toHaveText(
				'Kein Text auf Deutsch: belegt dort keinen Platz'
			);
			await expect(page.getByTestId(`posture-${english.own[0]}`)).toContainText('Veröffentlicht');
			await expect(page.getByTestId(`posture-missing-${german.own[0]}`)).toHaveText(
				'Kein Text auf Englisch: dort steht der Text auf Deutsch'
			);
			await expect(page.getByTestId(`posture-missing-${draft.own[0]}`)).toHaveText(
				'Kein Text auf Englisch'
			);
			await expect(page.getByTestId(`posture-${draft.own[0]}`)).toContainText('Entwurf');

			// A filter that hides rows turns the moves off.
			await page.getByTestId('posture-search').fill('Hosting');
			await expect(page.getByTestId(`posture-${german.own[0]}`)).toHaveCount(0);
			await expect(page.getByTestId(`posture-handle-${english.own[0]}`)).toBeDisabled();
			await expect(page.getByText('Zum Ordnen Filter zurücksetzen.')).toBeVisible();
		} finally {
			await fx.close();
		}
	});
});
