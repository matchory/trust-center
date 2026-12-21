import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import {
	createSubprocessor,
	setSubprocessorTranslation,
	updateSubprocessor
} from '../../src/lib/server/content/subprocessors';
import { createDb } from '../../src/lib/server/db';
import { subprocessor } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

/**
 * The subprocessors list. Serial, because a subprocessor's order is the whole
 * list's: one another worker created mid-test would make every move here a
 * stale one. Each test asserts on its own three rows, in their order relative
 * to each other, and removes them in `finally`.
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
				if (ids.length > 0) await db.delete(subprocessor).where(inArray(subprocessor.id, ids));
			} finally {
				await close();
			}
		}
	};
}

type Fixture = ReturnType<typeof openDb>;

/** Three subprocessors at the end of the list, in order. */
async function seedThree({ db, ids }: Fixture) {
	const suffix = randomUUID().slice(0, 8);
	const seeded: { id: string; name: string }[] = [];
	for (const n of [1, 2, 3]) {
		const name = `Anbieter ${n} ${suffix}`;
		const id = await createSubprocessor(db, {
			slug: `order-${suffix}-${n}`,
			name,
			legalEntity: `${name} GmbH`,
			country: 'FR',
			region: 'EU',
			hostingProvider: null,
			dpaUrl: null,
			startedAt: null,
			endedAt: null,
			position: 10_000 + n
		});
		ids.push(id);
		seeded.push({ id, name });
	}
	return { suffix, seeded, own: seeded.map((row) => row.id) };
}

/** The list's rows as their ids, in the order on screen, narrowed to `own`. */
async function orderOf(page: Page, own: string[]) {
	const testIds = await page
		.locator('tr[data-testid^="subprocessor-"]')
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid') ?? ''));
	return testIds
		.map((testId) => testId.replace(/^subprocessor-/, ''))
		.filter((id) => own.includes(id));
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

test.describe('subprocessors list', () => {
	// First in the file, while none of these is published: a segment that
	// hides every row says so, not that the list has no entries.
	test('a segment that hides every row says it is this view that is empty', async ({ page }) => {
		const fx = openDb();
		try {
			await seedThree(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/subprocessors?segment=published');
			await expect(page.getByTestId('subprocessor-no-matches')).toHaveText(
				'In dieser Ansicht ist nichts.'
			);
			await expect(page.getByTestId('subprocessors-empty')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	test('subprocessors are listed by name and reordered from the keyboard', async ({ page }) => {
		const fx = openDb();
		try {
			const { seeded, own } = await seedThree(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/subprocessors');

			await expect(page.getByTestId(`subprocessor-${own[0]}`)).toContainText(seeded[0]!.name);
			expect(await orderOf(page, own)).toEqual(own);

			await page.getByTestId(`subprocessor-menu-${own[2]}`).click();
			await moved(page, () =>
				page.getByTestId(`subprocessor-${own[2]}`).getByTestId('move-up').click()
			);

			await gotoAdmin(page, '/de/admin/subprocessors');
			expect(await orderOf(page, own)).toEqual([own[0], own[2], own[1]]);
		} finally {
			await fx.close();
		}
	});

	test('a subprocessor is reordered by dragging', async ({ page }) => {
		const fx = openDb();
		try {
			const { own } = await seedThree(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/subprocessors');

			await moved(page, () =>
				page
					.getByTestId(`subprocessor-handle-${own[0]}`)
					.dragTo(page.getByTestId(`subprocessor-${own[1]}`))
			);

			await gotoAdmin(page, '/de/admin/subprocessors');
			expect(await orderOf(page, own)).toEqual([own[1], own[0], own[2]]);
		} finally {
			await fx.close();
		}
	});

	test('a stale reorder is refused', async ({ page }) => {
		const fx = openDb();
		try {
			const { suffix, own } = await seedThree(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/subprocessors');

			// Somebody else adds a subprocessor after the page loaded, so the
			// order the page submits no longer names every subprocessor.
			fx.ids.push(
				await createSubprocessor(fx.db, {
					slug: `order-${suffix}-4`,
					name: `Anbieter 4 ${suffix}`,
					legalEntity: 'Anbieter 4 GmbH',
					country: 'FR',
					region: 'EU',
					hostingProvider: null,
					dpaUrl: null,
					startedAt: null,
					endedAt: null,
					position: 10_004
				})
			);

			await page.getByTestId(`subprocessor-menu-${own[2]}`).click();
			await page.getByTestId(`subprocessor-${own[2]}`).getByTestId('move-up').click();

			await expect(page.getByTestId('reorder-refused')).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	// Without a translation the portal skips a published subprocessor, so its
	// chip does not say "published"; one with a start ahead is announced, with
	// its day; a filter that hides rows turns moves off.
	test('the status chip is the portal’s truth, and filters stop the moves', async ({ page }) => {
		const fx = openDb();
		try {
			const { suffix, own } = await seedThree(fx);
			await updateSubprocessor(fx.db, own[0]!, { published: true });
			await setSubprocessorTranslation(fx.db, own[2]!, 'de', {
				purpose: 'Rechenzentrum',
				dataCategories: 'Alle'
			});
			await updateSubprocessor(fx.db, own[2]!, {
				published: true,
				startedAt: new Date('2099-03-01T00:00:00Z')
			});
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/subprocessors');

			await expect(page.getByTestId(`subprocessor-${own[0]}`)).toContainText(
				'Veröffentlicht, nicht gezeigt'
			);
			await expect(page.getByTestId(`subprocessor-${own[1]}`)).toContainText('Entwurf');
			await expect(page.getByTestId(`subprocessor-${own[2]}`)).toContainText(
				'Angekündigt, ab 01.03.2099'
			);
			await expect(page.getByTestId(`subprocessor-${own[2]}`)).toContainText('Rechenzentrum');

			await page.getByTestId('subprocessors-search').fill(`Anbieter 2 ${suffix}`);
			await expect(page.getByTestId(`subprocessor-${own[0]}`)).toHaveCount(0);
			await expect(page.getByTestId(`subprocessor-handle-${own[1]}`)).toBeDisabled();
			await expect(page.getByText('Zum Ordnen Filter zurücksetzen.')).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	// Names, never codes: the country by its name with its flag, and a
	// monogram with "no logo" where nothing is stored.
	test('a row names its country and shows a monogram without a logo', async ({ page }) => {
		const fx = openDb();
		try {
			const { own } = await seedThree(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/subprocessors');

			const row = page.getByTestId(`subprocessor-${own[0]}`);
			await expect(row).toContainText('Frankreich');
			await expect(row).not.toContainText(/\bFR\b/);
			await expect(row.getByTestId('vendor-monogram')).toBeVisible();
			await expect(row.getByTestId('vendor-logo')).toHaveCount(0);
			await expect(row).toContainText('Kein Logo');
		} finally {
			await fx.close();
		}
	});
});
