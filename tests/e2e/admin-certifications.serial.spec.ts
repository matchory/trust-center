import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import {
	createCertification,
	updateCertification
} from '../../src/lib/server/content/certifications';
import { createDb } from '../../src/lib/server/db';
import { certification } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

/**
 * The certifications list. Serial, because a certification's order is the
 * whole list's: a certification another worker created mid-test would make
 * every move here a stale one. Each test asserts on its own three rows, in
 * their order relative to each other, and removes them in `finally`.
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
				if (ids.length > 0) await db.delete(certification).where(inArray(certification.id, ids));
			} finally {
				await close();
			}
		}
	};
}

type Fixture = ReturnType<typeof openDb>;

/** Three certifications at the end of the list, in order. */
async function seedThree({ db, ids }: Fixture) {
	const suffix = randomUUID().slice(0, 8);
	const seeded: { id: string; framework: string }[] = [];
	for (const n of [1, 2, 3]) {
		const framework = `Rahmen ${n} ${suffix}`;
		const id = await createCertification(db, {
			slug: `order-${suffix}-${n}`,
			framework,
			issuer: null,
			validFrom: null,
			validUntil: null,
			certificateDocumentId: null,
			position: 10_000 + n
		});
		ids.push(id);
		seeded.push({ id, framework });
	}
	return { suffix, seeded, own: seeded.map((row) => row.id) };
}

/** The list's rows as their ids, in the order on screen, narrowed to `own`. */
async function orderOf(page: Page, own: string[]) {
	const testIds = await page
		.locator('tr[data-testid^="certification-"]')
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid') ?? ''));
	return testIds
		.map((testId) => testId.replace(/^certification-/, ''))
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

test.describe('certifications list', () => {
	// First in the file, while no certification is published: a segment that
	// hides every row says so, not that the list has no entries.
	test('a segment that hides every row says it is this view that is empty', async ({ page }) => {
		const fx = openDb();
		try {
			await seedThree(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/certifications?segment=published');
			await expect(page.getByTestId('certification-no-matches')).toHaveText(
				'In dieser Ansicht ist nichts.'
			);
			await expect(page.getByTestId('certifications-empty')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	test('certifications are listed by framework and reordered from the keyboard', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { seeded, own } = await seedThree(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/certifications');

			await expect(page.getByTestId(`certification-${own[0]}`)).toContainText(seeded[0]!.framework);
			expect(await orderOf(page, own)).toEqual(own);

			await page.getByTestId(`certification-menu-${own[2]}`).click();
			await moved(page, () =>
				page.getByTestId(`certification-${own[2]}`).getByTestId('move-up').click()
			);

			await gotoAdmin(page, '/de/admin/certifications');
			expect(await orderOf(page, own)).toEqual([own[0], own[2], own[1]]);
		} finally {
			await fx.close();
		}
	});

	test('a certification is reordered by dragging', async ({ page }) => {
		const fx = openDb();
		try {
			const { own } = await seedThree(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/certifications');

			await moved(page, () =>
				page
					.getByTestId(`certification-handle-${own[0]}`)
					.dragTo(page.getByTestId(`certification-${own[1]}`))
			);

			await gotoAdmin(page, '/de/admin/certifications');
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
			await gotoAdmin(page, '/de/admin/certifications');

			// Somebody else adds a certification after the page loaded, so the
			// order the page submits no longer names every certification.
			fx.ids.push(
				await createCertification(fx.db, {
					slug: `order-${suffix}-4`,
					framework: `Rahmen 4 ${suffix}`,
					issuer: null,
					validFrom: null,
					validUntil: null,
					certificateDocumentId: null,
					position: 10_004
				})
			);

			await page.getByTestId(`certification-menu-${own[2]}`).click();
			await page.getByTestId(`certification-${own[2]}`).getByTestId('move-up').click();

			await expect(page.getByTestId('reorder-refused')).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('a reorder from a tab that missed somebody else’s move is refused, and theirs stays', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { own } = await seedThree(fx);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/certifications');

			// Somebody else swaps the first two after the page loaded.
			await fx.db
				.update(certification)
				.set({ position: 10_002 })
				.where(inArray(certification.id, [own[0]!]));
			await fx.db
				.update(certification)
				.set({ position: 10_001 })
				.where(inArray(certification.id, [own[1]!]));

			await page.getByTestId(`certification-menu-${own[2]}`).click();
			await page.getByTestId(`certification-${own[2]}`).getByTestId('move-up').click();
			await expect(page.getByTestId('reorder-refused')).toBeVisible();
			await expect.poll(() => orderOf(page, own)).toEqual([own[1], own[0], own[2]]);
		} finally {
			await fx.close();
		}
	});

	// Without a scope the home page skips a published certification, so its
	// chip does not say "published"; a filter that hides rows turns moves off.
	test('the status chip is the portal’s truth, and filters stop the moves', async ({ page }) => {
		const fx = openDb();
		try {
			const { suffix, own } = await seedThree(fx);
			await updateCertification(fx.db, own[0]!, { published: true });
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/certifications');

			await expect(page.getByTestId(`certification-${own[0]}`)).toContainText(
				'Veröffentlicht, nicht gezeigt'
			);
			await expect(page.getByTestId(`certification-${own[1]}`)).toContainText('Entwurf');

			await page.getByTestId('certifications-search').fill(`Rahmen 2 ${suffix}`);
			await expect(page.getByTestId(`certification-${own[0]}`)).toHaveCount(0);
			await expect(page.getByTestId(`certification-handle-${own[1]}`)).toBeDisabled();
			await expect(page.getByText('Zum Ordnen Filter zurücksetzen.')).toBeVisible();
		} finally {
			await fx.close();
		}
	});
});
