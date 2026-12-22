import { randomUUID } from 'node:crypto';
import { asc, eq, inArray, isNotNull } from 'drizzle-orm';
import { expect, test, type Page } from './fixtures';
import {
	createCategory,
	createDocument,
	setCategoryTranslation,
	setDocumentTranslation,
	updateDocument
} from '../../src/lib/server/content/documents';
import { createDb } from '../../src/lib/server/db';
import { document as documentTable, documentCategory } from '../../src/lib/server/db/schema';
import { gotoAdmin, signInAsAdmin } from '../helpers/admin';

/**
 * The documents list: "Auf der Startseite" with five places, then one section
 * per category. Serial, because the pins are the whole table's and the home
 * page reads them: a pin another worker made mid-test would take a place or
 * make every move here a stale one. Each test seeds its own category, asserts
 * on its own rows, and removes them in `finally`, which unpins them too.
 */
function openDb() {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error('DATABASE_URL is not set');
	const { db, close } = createDb(databaseUrl);
	const categories: string[] = [];
	return {
		db,
		categories,
		async close() {
			try {
				// A category's documents cascade with it.
				if (categories.length > 0) {
					await db.delete(documentCategory).where(inArray(documentCategory.id, categories));
				}
			} finally {
				await close();
			}
		}
	};
}

type Fixture = ReturnType<typeof openDb>;

/** A named category of `count` documents, the first `published` of them published. */
async function seed(fx: Fixture, count: number, published: number) {
	const suffix = randomUUID().slice(0, 8);
	const categoryId = await createCategory(fx.db, { slug: `list-${suffix}`, position: 90 });
	fx.categories.push(categoryId);
	await setCategoryTranslation(fx.db, categoryId, 'de', { name: `Liste ${suffix}` });
	const rows: { id: string; slug: string; title: string }[] = [];
	for (let n = 0; n < count; n++) {
		const slug = `list-${suffix}-${n + 1}`;
		const title = `Dokument ${n + 1} ${suffix}`;
		const id = await createDocument(fx.db, { slug, categoryId, tier: 'request' });
		await setDocumentTranslation(fx.db, id, 'de', { title, summary: null });
		if (n < published) await updateDocument(fx.db, id, { status: 'published' });
		rows.push({ id, slug, title });
	}
	return { suffix, categoryId, rows, own: rows.map((row) => row.id) };
}

/** A table's rows as ids, in the order on screen, narrowed to `own`. */
async function orderIn(page: Page, prefix: string, scope: string, own: string[]) {
	const testIds = await page
		.getByTestId(scope)
		.locator(`tr[data-testid^="${prefix}-"]`)
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid') ?? ''));
	return testIds.map((testId) => testId.slice(prefix.length + 1)).filter((id) => own.includes(id));
}

/** A move submits a form; wait for its answer and the data reload after it. */
async function moved(page: Page, action: string, move: () => Promise<unknown>) {
	await Promise.all([
		page.waitForResponse(
			(response) => response.request().method() === 'POST' && response.url().includes(action)
		),
		move()
	]);
	await page.waitForFunction(() => !('submitting' in document.documentElement.dataset));
}

async function pins(fx: Fixture) {
	const rows = await fx.db
		.select({ id: documentTable.id })
		.from(documentTable)
		.where(isNotNull(documentTable.pinPosition))
		.orderBy(asc(documentTable.pinPosition));
	return rows.map((row) => row.id);
}

async function positions(fx: Fixture, ids: string[]) {
	const rows = await fx.db
		.select({ id: documentTable.id, position: documentTable.position })
		.from(documentTable)
		.where(inArray(documentTable.id, ids));
	return ids.map((id) => rows.find((row) => row.id === id)!.position);
}

test.beforeAll(async () => {
	// The pins are one list: none left from elsewhere may take a place here.
	const fx = openDb();
	try {
		await fx.db.update(documentTable).set({ pinPosition: null });
	} finally {
		await fx.close();
	}
});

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

test.describe('documents list', () => {
	test('a category is reordered from the keyboard and by drag, with tier words and status chips', async ({
		page
	}) => {
		const fx = openDb();
		try {
			const { categoryId, own } = await seed(fx, 3, 1);
			const [a, b, c] = own as [string, string, string];
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/documents');

			const section = `document-section-${categoryId}`;
			await expect(page.getByTestId(section)).toContainText('Liste');
			await expect(page.getByTestId(`document-${a}`)).toContainText('Auf Anfrage');
			await expect(page.getByTestId(`document-${a}`)).toContainText('Veröffentlicht');
			await expect(page.getByTestId(`document-${b}`)).toContainText('Entwurf');

			// ⌥↓ on a: it comes after b.
			await page.getByTestId(`document-handle-${a}`).focus();
			await moved(page, 'reorder', () => page.keyboard.press('Alt+ArrowDown'));
			expect(await orderIn(page, 'document', section, own)).toEqual([b, a, c]);

			// c dragged onto b: it comes first.
			await moved(page, 'reorder', () =>
				page.getByTestId(`document-handle-${c}`).dragTo(page.getByTestId(`document-${b}`))
			);
			await gotoAdmin(page, '/de/admin/documents');
			expect(await orderIn(page, 'document', section, own)).toEqual([c, b, a]);
			expect(await positions(fx, [c, b, a])).toEqual([0, 1, 2]);
		} finally {
			await fx.close();
		}
	});

	test('a stale order is refused', async ({ page }) => {
		const fx = openDb();
		try {
			const { suffix, categoryId, own } = await seed(fx, 2, 0);
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/documents');

			// Somebody adds a document to the category after the page loaded, so
			// the order the page submits no longer names every one.
			await createDocument(fx.db, { slug: `list-${suffix}-late`, categoryId });

			await page.getByTestId(`document-menu-${own[1]}`).click();
			await page.getByTestId(`document-${own[1]}`).getByTestId('move-up').click();
			await expect(page.getByTestId('reorder-refused')).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('pinning from the menu and by drag, ordering the pins, and unpinning', async ({ page }) => {
		const fx = openDb();
		try {
			const { rows, own } = await seed(fx, 3, 2);
			const [a, b, c] = own as [string, string, string];
			// Both tables on screen at once: a native drag that has to scroll to
			// its target is dropped on the way.
			await page.setViewportSize({ width: 1280, height: 4000 });
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/documents');

			const pinned = page.getByTestId('documents-pinned');
			await expect(pinned).toContainText('Auf der Startseite: 0 von 5 Plätzen belegt');
			await expect(page.getByTestId('document-pinned-section-pinned-empty')).toBeVisible();

			// The menu pins a.
			await page.getByTestId(`document-menu-${a}`).click();
			await moved(page, '?/pin', () =>
				page.getByTestId(`document-${a}`).getByTestId('pin').click()
			);
			await expect(page.getByTestId(`document-pinned-${a}`)).toContainText(rows[0]!.title);
			await expect(page.getByTestId(`document-pinned-marker-${a}`)).toHaveText(
				'Auf der Startseite angeheftet'
			);
			expect(await pins(fx)).toEqual([a]);

			// c dragged onto the pinned a: pinned, and a draft says it takes no place.
			await moved(page, '?/pin', () =>
				page.getByTestId(`document-handle-${c}`).dragTo(page.getByTestId(`document-pinned-${a}`))
			);
			expect((await pins(fx)).sort()).toEqual([a, c].sort());
			await expect(page.getByTestId(`document-pinned-note-${c}`)).toHaveText(
				'Angeheftet, aber nicht veröffentlicht: Die Startseite zeigt es nicht, einen der Plätze belegt es trotzdem.'
			);

			// b from the menu, then moved first among the pins with ⌥↑ twice.
			await page.getByTestId(`document-menu-${b}`).click();
			await moved(page, '?/pin', () =>
				page.getByTestId(`document-${b}`).getByTestId('pin').click()
			);
			for (let n = 0; n < 2; n++) {
				await page.getByTestId(`document-pinned-handle-${b}`).focus();
				await moved(page, '?/pin', () => page.keyboard.press('Alt+ArrowUp'));
			}
			expect((await pins(fx))[0]).toBe(b);

			// The home page shows the published pins in pin order, and not the draft.
			await page.goto('/de');
			const home = page.getByTestId('home-documents');
			await expect(home.getByTestId(`home-document-${rows[1]!.slug}`)).toBeVisible();
			await expect(home.getByTestId(`home-document-${rows[0]!.slug}`)).toBeVisible();
			await expect(home.getByTestId(`home-document-${rows[2]!.slug}`)).toHaveCount(0);

			// The editor says so too.
			await gotoAdmin(page, `/de/admin/documents/${b}`);
			await expect(page.getByTestId('publish-sentence')).toContainText(
				'Auf der Startseite angeheftet.'
			);

			// Unpinned from the pinned table's menu, and by dragging a pin out.
			await gotoAdmin(page, '/de/admin/documents');
			await page.getByTestId(`document-pinned-menu-${a}`).click();
			await moved(page, '?/pin', () =>
				page.getByTestId(`document-pinned-${a}`).getByTestId('unpin').click()
			);
			expect(await pins(fx)).not.toContain(a);
			await moved(page, '?/pin', () =>
				page.getByTestId(`document-pinned-handle-${c}`).dragTo(page.getByTestId(`document-${a}`))
			);
			expect(await pins(fx)).toEqual([b]);
		} finally {
			await fx.close();
		}
	});

	// A pin list naming fewer documents unpins the rest, so it carries the pins
	// the page loaded: a tab left open after somebody else pinned is refused,
	// and never unpins theirs.
	test('a pin from a stale tab is refused and unpins nothing', async ({ page }) => {
		const fx = openDb();
		try {
			const { own } = await seed(fx, 2, 2);
			const [a, b] = own as [string, string];
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/documents');

			// Somebody pins b after the page loaded.
			await fx.db.update(documentTable).set({ pinPosition: 0 }).where(eq(documentTable.id, b));

			let reloads = 0;
			page.on('request', (request) => {
				if (request.url().includes('__data.json')) reloads++;
			});
			await page.getByTestId(`document-menu-${a}`).click();
			await moved(page, '?/pin', () =>
				page.getByTestId(`document-${a}`).getByTestId('pin').click()
			);
			await expect(page.getByTestId('reorder-refused')).toBeVisible();
			expect(await pins(fx)).toEqual([b]);
			// The server's pins are what the page shows now, after one reload.
			await expect(page.getByTestId(`document-pinned-${b}`)).toBeVisible();
			expect(reloads).toBe(1);

			// Refused a second time on the same page, it reloads again.
			await fx.db.update(documentTable).set({ pinPosition: null }).where(eq(documentTable.id, b));
			await page.getByTestId(`document-menu-${a}`).click();
			await moved(page, '?/pin', () =>
				page.getByTestId(`document-${a}`).getByTestId('pin').click()
			);
			await expect(page.getByTestId('reorder-refused')).toBeVisible();
			await expect(page.getByTestId(`document-pinned-${b}`)).toHaveCount(0);
			expect(await pins(fx)).toEqual([]);
			expect(reloads).toBe(2);

			// The reload is part of the submit: until it is in, no second pin can
			// start from the pins that were just refused.
			await fx.db.update(documentTable).set({ pinPosition: 0 }).where(eq(documentTable.id, b));
			const reload = await holdReload(page);
			await page.getByTestId(`document-menu-${a}`).click();
			await page.getByTestId(`document-${a}`).getByTestId('pin').click();
			await reload.underWay();
			expect(await submitting(page)).toBe(true);
			await reload.release();
			await expect(page.getByTestId(`document-pinned-${b}`)).toBeVisible();
		} finally {
			await fx.close();
		}
	});

	test('a full home page refuses a sixth pin and says why', async ({ page }) => {
		const fx = openDb();
		try {
			const { own } = await seed(fx, 6, 0);
			await fx.db
				.update(documentTable)
				.set({ pinPosition: 0 })
				.where(eq(documentTable.id, own[0]!));
			for (const [index, id] of own.slice(1, 5).entries()) {
				await fx.db
					.update(documentTable)
					.set({ pinPosition: index + 1 })
					.where(eq(documentTable.id, id));
			}
			const extra = own[5]!;
			const full =
				'Die Startseite hat 5 Plätze, und alle sind belegt. Lösen Sie zuerst ein Dokument von der Startseite.';
			await signInAsAdmin(page);
			await gotoAdmin(page, '/de/admin/documents');

			await expect(page.getByTestId('documents-pinned')).toContainText(
				'Auf der Startseite: 5 von 5 Plätzen belegt'
			);
			// Tall enough that the drag's source and target are both on screen: the
			// list holds every document the run has made so far, and a native drag
			// that has to scroll to its target is dropped on the way.
			await page.setViewportSize({ width: 1280, height: 4000 });
			await page
				.getByTestId(`document-handle-${extra}`)
				.dragTo(page.getByTestId(`document-pinned-${own[0]}`));
			await expect(page.getByTestId('document-pinned-full')).toHaveText(full);
			await page.getByTestId(`document-menu-${extra}`).click();
			await expect(page.getByTestId(`document-${extra}`).getByTestId('pin')).toBeDisabled();
			await expect(page.getByTestId(`document-${extra}`).getByTestId('pin-full')).toHaveText(full);
			await page.keyboard.press('Escape');

			expect(await pins(fx)).not.toContain(extra);
		} finally {
			await fx.close();
		}
	});
});
