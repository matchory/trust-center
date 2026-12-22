import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import { createGroup, setGroupTranslation } from '../../src/lib/server/access/groups';
import {
	answerCategories,
	controlGroups,
	documentCategories,
	type CategoryStore
} from '../../src/lib/server/content/categories';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantGroup,
	accessGroup,
	answerCategory,
	controlGroup,
	document as documentTable,
	documentCategory,
	requester
} from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin, submitAndWait, openConfirm } from '../helpers/admin';
import { seedGrant, seedRequester } from '../setup/fixtures';

/**
 * The small editors' lists: control groups, document and FAQ categories, and
 * document groups. Serial, because each list's order is the whole list's: a
 * row another worker created mid-test would make every move here a stale
 * one. Each test asserts on its own three rows, in their order relative to
 * each other, and removes what it made in `finally`.
 */

type Kind = {
	name: string;
	path: string;
	testId: string;
	table: typeof controlGroup | typeof documentCategory | typeof answerCategory | typeof accessGroup;
	create: (db: Db, slug: string, position: number) => Promise<string>;
	rename: (db: Db, id: string, name: string) => Promise<void>;
};

const storeKind = (store: CategoryStore) => ({
	create: (db: Db, slug: string, position: number) => store.create(db, { slug, position }),
	rename: (db: Db, id: string, name: string) =>
		store.setTranslation(db, id, 'de', { name, description: null })
});

const KINDS: Kind[] = [
	{
		name: 'control groups',
		path: '/de/admin/controls/groups',
		testId: 'group',
		table: controlGroup,
		...storeKind(controlGroups)
	},
	{
		name: 'document categories',
		path: '/de/admin/documents/categories',
		testId: 'category',
		table: documentCategory,
		...storeKind(documentCategories)
	},
	{
		name: 'FAQ categories',
		path: '/de/admin/faq/categories',
		testId: 'category',
		table: answerCategory,
		...storeKind(answerCategories)
	},
	{
		name: 'document groups',
		path: '/de/admin/groups',
		testId: 'group',
		table: accessGroup,
		create: (db, slug, position) => createGroup(db, { slug, position }),
		rename: (db, id, name) => setGroupTranslation(db, id, 'de', { name, description: null })
	}
];

function openDb() {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const cleanup: (() => Promise<unknown>)[] = [];
	return {
		db,
		cleanup,
		async close() {
			try {
				for (const step of cleanup.reverse()) await step();
			} finally {
				await close();
			}
		}
	};
}

type Fixture = ReturnType<typeof openDb>;

/** Three rows at the end of the list, named "<n> <suffix>", in order. */
async function seedThree(fx: Fixture, kind: Kind) {
	const suffix = randomUUID().slice(0, 8);
	const own: string[] = [];
	for (const n of [1, 2, 3]) {
		const id = await kind.create(fx.db, `order-${suffix}-${n}`, 10_000 + n);
		await kind.rename(fx.db, id, `Reihe ${n} ${suffix}`);
		own.push(id);
		fx.cleanup.push(() => fx.db.delete(kind.table).where(eq(kind.table.id, id)));
	}
	return { suffix, own };
}

/** The list's rows as their ids, in the order on screen, narrowed to `own`. */
async function orderOf(page: Page, kind: Kind, own: string[]) {
	const testIds = await page
		.locator(`tr[data-testid^="${kind.testId}-"]`)
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid') ?? ''));
	return testIds
		.map((testId) => testId.slice(kind.testId.length + 1))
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

/** Counts the page's data reloads from here on. */
function countReloads(page: Page) {
	let count = 0;
	page.on('request', (request) => {
		if (request.url().includes('__data.json')) count++;
	});
	return () => count;
}

/**
 * Holds the page's data reload until released, to look at the page while it is
 * on its way.
 */
async function holdReload(page: Page) {
	let release = () => {};
	const released = new Promise<void>((resolve) => (release = resolve));
	const asked = page.waitForRequest((request) => request.url().includes('__data.json'));
	await page.route('**/__data.json*', async (route) => {
		await released;
		await route.continue();
	});
	return {
		/** Resolves once the reload is under way and the submit had time to end without it. */
		async underWay() {
			await asked;
			await page.waitForTimeout(250);
		},
		async release() {
			release();
			await page.waitForFunction(() => !('submitting' in document.documentElement.dataset));
			await page.unroute('**/__data.json*');
		}
	};
}
const submitting = (page: Page) =>
	page.evaluate(() => 'submitting' in document.documentElement.dataset);

for (const kind of KINDS) {
	test.describe(kind.name, () => {
		test('are listed by name, and reordered from the keyboard menu', async ({ page }) => {
			const fx = openDb();
			try {
				const { suffix, own } = await seedThree(fx, kind);
				await signInAsAdmin(page);
				await gotoAdmin(page, kind.path);

				await expect(page.getByTestId(`${kind.testId}-${own[0]}`)).toContainText(
					`Reihe 1 ${suffix}`
				);
				expect(await orderOf(page, kind, own)).toEqual(own);

				await page.getByTestId(`${kind.testId}-menu-${own[2]}`).click();
				await moved(page, () =>
					page.getByTestId(`${kind.testId}-${own[2]}`).getByTestId('move-up').click()
				);

				await gotoAdmin(page, kind.path);
				expect(await orderOf(page, kind, own)).toEqual([own[0], own[2], own[1]]);
			} finally {
				await fx.close();
			}
		});

		test('are reordered by dragging', async ({ page }) => {
			const fx = openDb();
			try {
				const { own } = await seedThree(fx, kind);
				await signInAsAdmin(page);
				await gotoAdmin(page, kind.path);

				await moved(page, () =>
					page
						.getByTestId(`${kind.testId}-handle-${own[0]}`)
						.dragTo(page.getByTestId(`${kind.testId}-${own[1]}`))
				);

				await gotoAdmin(page, kind.path);
				expect(await orderOf(page, kind, own)).toEqual([own[1], own[0], own[2]]);
			} finally {
				await fx.close();
			}
		});

		test('a reorder from a tab that missed somebody else’s move is refused, and theirs stays', async ({
			page
		}) => {
			test.skip(
				kind.name !== 'document categories' && kind.name !== 'document groups',
				'one category kind and document groups carry this case'
			);
			const fx = openDb();
			try {
				const { own } = await seedThree(fx, kind);
				await signInAsAdmin(page);
				await gotoAdmin(page, kind.path);

				// Somebody else swaps the first two after the page loaded.
				await fx.db.update(kind.table).set({ position: 10_002 }).where(eq(kind.table.id, own[0]!));
				await fx.db.update(kind.table).set({ position: 10_001 }).where(eq(kind.table.id, own[1]!));

				await page.getByTestId(`${kind.testId}-menu-${own[2]}`).click();
				// The reload is part of the submit: until it is in, no second move can
				// start from the order that was just refused.
				const reload = await holdReload(page);
				await page.getByTestId(`${kind.testId}-${own[2]}`).getByTestId('move-up').click();
				await reload.underWay();
				expect(await submitting(page)).toBe(true);
				await reload.release();
				await expect(page.getByTestId('reorder-refused')).toBeVisible();

				// The list reloads the order as it stands: theirs, untouched.
				await expect.poll(() => orderOf(page, kind, own)).toEqual([own[1], own[0], own[2]]);

				// Refused again on the same page: it reloads again, and once.
				await fx.db.update(kind.table).set({ position: 10_000 }).where(eq(kind.table.id, own[2]!));
				const reloads = countReloads(page);
				await page.getByTestId(`${kind.testId}-menu-${own[0]}`).click();
				await moved(page, () =>
					page.getByTestId(`${kind.testId}-${own[0]}`).getByTestId('move-up').click()
				);
				await expect(page.getByTestId('reorder-refused')).toBeVisible();
				await expect.poll(() => orderOf(page, kind, own)).toEqual([own[2], own[1], own[0]]);
				expect(reloads()).toBe(1);
			} finally {
				await fx.close();
			}
		});

		test('a reorder from a page that missed a new one is refused', async ({ page }) => {
			const fx = openDb();
			try {
				const { suffix, own } = await seedThree(fx, kind);
				await signInAsAdmin(page);
				await gotoAdmin(page, kind.path);

				// Somebody else adds one after the page loaded, so the order the page
				// submits no longer names every row.
				const late = await kind.create(fx.db, `order-${suffix}-4`, 10_004);
				fx.cleanup.push(() => fx.db.delete(kind.table).where(eq(kind.table.id, late)));

				await page.getByTestId(`${kind.testId}-menu-${own[2]}`).click();
				await page.getByTestId(`${kind.testId}-${own[2]}`).getByTestId('move-up').click();
				await expect(page.getByTestId('reorder-refused')).toBeVisible();
			} finally {
				await fx.close();
			}
		});
	});
}

test.describe('the small editors', () => {
	test('a category with documents says what blocks its delete, with the count', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const suffix = randomUUID().slice(0, 8);
			const id = await documentCategories.create(fx.db, { slug: `held-${suffix}` });
			await documentCategories.setTranslation(fx.db, id, 'de', { name: `Voll ${suffix}` });
			fx.cleanup.push(() => fx.db.delete(documentCategory).where(eq(documentCategory.id, id)));
			const docs: string[] = [];
			for (const n of [1, 2]) {
				const [row] = await fx.db
					.insert(documentTable)
					.values({ slug: `held-${suffix}-${n}`, categoryId: id, tier: 'public' })
					.returning({ id: documentTable.id });
				docs.push(row!.id);
			}
			fx.cleanup.push(() => fx.db.delete(documentTable).where(inArray(documentTable.id, docs)));

			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/documents/categories');
			await expect(page.getByTestId(`category-held-held-${suffix}`)).toHaveText('2 Dokumente');
			await page.getByTestId(`category-row-held-${suffix}`).getByRole('link').click();

			await expect(page.getByTestId('category-delete-blocked')).toHaveText(
				'Diese Kategorie enthält 2 Dokumente. Eine Kategorie lässt sich erst löschen, wenn sie leer ist: Ordnen Sie die Dokumente einer anderen Kategorie zu oder löschen Sie sie.'
			);
			await expect(page.getByTestId('delete')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	test('an empty control group is renamed in one save and deleted after saying what goes', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const suffix = randomUUID().slice(0, 8);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/controls/groups');
			await page.getByTestId('group-new').click();
			await page.getByTestId('group-name-de').fill(`Netz ${suffix}`);
			await page.getByTestId('group-description-de').fill('Netzwerk und Perimeter');
			await page.getByTestId('group-name-en').fill(`Network ${suffix}`);
			await submitAndWait(page, 'group-create', '?/create');
			const row = page.getByTestId(`group-row-netz-${suffix}`);
			await expect(row).toContainText(`Netz ${suffix}`);
			const [made] = await fx.db
				.select({ id: controlGroup.id })
				.from(controlGroup)
				.where(eq(controlGroup.slug, `netz-${suffix}`));
			fx.cleanup.push(() => fx.db.delete(controlGroup).where(eq(controlGroup.id, made!.id)));

			await row.getByRole('link').click();
			await expect(page.getByTestId('group-description-de')).toHaveValue('Netzwerk und Perimeter');
			await page.getByTestId('locale-tab-en').click();
			await page.getByTestId('group-name-en').fill(`Networks ${suffix}`);
			await page.getByTestId('locale-tab-de').click();
			await page.getByTestId('group-name-de').fill(`Netze ${suffix}`);
			await expect(page.getByTestId('save-bar-changes')).toContainText('Name (English)');

			// A refused text is said under its own field; nothing was, once.
			await page.getByTestId('locale-tab-en').click();
			const long = page.getByTestId('group-description-en');
			await long.evaluate((field) => field.removeAttribute('maxlength'));
			await long.fill('x'.repeat(20_001));
			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('error-group-description')).toContainText(
				'Höchstens 20.000 Zeichen.'
			);
			await long.fill('');

			await submitAndWait(page, 'save-bar-save', '?/save');
			await expect(page.getByTestId('save-bar')).toHaveCount(0);

			await gotoAdmin(page, '/de/admin/controls/groups');
			await expect(row).toContainText(`Netze ${suffix}`);
			await row.getByRole('link').click();
			await expect(page.getByTestId('group-delete-sentence')).toHaveText(
				'Gelöscht werden die Gruppe und ihre Namen und Beschreibungen in allen Sprachen.'
			);
			expect(await openConfirm(page, 'delete')).toBe(
				`Die Maßnahmengruppe „Netze ${suffix}“ löschen? Das lässt sich nicht rückgängig machen.`
			);
			await page.getByTestId('delete-confirm').click();
			await expect(page).toHaveURL(/\/de\/admin\/controls\/groups$/);
			await expect(row).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});

	test('a document group a grant includes says so, and offers no delete', async ({ page }) => {
		const fx = openDb();
		try {
			const suffix = randomUUID().slice(0, 8);
			const groupId = await createGroup(fx.db, { slug: `granted-${suffix}` });
			await setGroupTranslation(fx.db, groupId, 'de', {
				name: `Vergeben ${suffix}`,
				description: null
			});
			fx.cleanup.push(() => fx.db.delete(accessGroup).where(eq(accessGroup.id, groupId)));
			const requesterId = await seedRequester(fx.db);
			fx.cleanup.push(() => fx.db.delete(requester).where(eq(requester.id, requesterId)));
			const grantId = await seedGrant(fx.db, { requesterId });
			fx.cleanup.push(() => fx.db.delete(accessGrant).where(eq(accessGrant.id, grantId)));
			await fx.db.insert(accessGrantGroup).values({ grantId, groupId });

			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/groups');
			await page.getByTestId(`group-row-granted-${suffix}`).getByRole('link').click();
			await expect(page.getByTestId('group-delete-blocked')).toHaveText(
				'1 Freigabe umfasst diese Gruppe. Solange eine Freigabe sie umfasst, auch eine beendete, lässt sich die Gruppe nicht löschen.'
			);
			await expect(page.getByTestId('delete')).toHaveCount(0);
		} finally {
			await fx.close();
		}
	});
});
