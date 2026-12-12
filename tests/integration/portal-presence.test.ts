import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	answer,
	answerTranslation,
	control,
	controlGroup,
	controlGroupTranslation,
	controlTranslation,
	document,
	documentCategory,
	documentCategoryTranslation,
	documentTranslation,
	subprocessor,
	updatePost,
	updatePostTranslation
} from '../../src/lib/server/db/schema';
import { presentSections } from '../../src/lib/server/content/presence';
import { insertAnswerCategory } from '../helpers/answers';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

class Rollback extends Error {}

/**
 * `presentSections` answers about the whole database, and the integration files
 * share one. Rather than sweep other files' rows away, each case withdraws every
 * published row inside a transaction it then rolls back, so it sees an empty
 * portal and leaves nothing behind either way.
 */
async function inEmptyPortal(body: (tx: Db) => Promise<void>): Promise<void> {
	await db
		.transaction(async (tx) => {
			await tx.update(document).set({ status: 'draft' });
			await tx.update(control).set({ published: false });
			await tx.update(subprocessor).set({ published: false });
			await tx.update(answer).set({ published: false });
			await tx.update(updatePost).set({ publishedAt: null });
			// A transaction is a database for every query presentSections makes; the
			// types differ only in the pool handle it never touches.
			await body(tx as unknown as Db);
			throw new Rollback();
		})
		.catch((error) => {
			if (!(error instanceof Rollback)) throw error;
		});
}

/** Translated by default, as a list needs it; `named: false` leaves both names out. */
async function insertDocument(tx: Db, status: 'draft' | 'published', named = true) {
	const [category] = await tx
		.insert(documentCategory)
		.values({ slug: `presence-${status}-${crypto.randomUUID()}` })
		.returning({ id: documentCategory.id });
	const [row] = await tx
		.insert(document)
		.values({
			slug: `presence-${status}-${crypto.randomUUID()}`,
			categoryId: category!.id,
			tier: 'request',
			status
		})
		.returning({ id: document.id });
	if (!named) return { documentId: row!.id, categoryId: category!.id };

	await tx
		.insert(documentCategoryTranslation)
		.values({ categoryId: category!.id, locale: 'en', name: 'Policies' });
	await tx
		.insert(documentTranslation)
		.values({ documentId: row!.id, locale: 'en', title: 'A policy' });
	return { documentId: row!.id, categoryId: category!.id };
}

/** A German visitor on a portal whose default is English, so both locales count. */
const LOCALES = { locale: 'de', defaultLocale: 'en' };
const present = (tx: Db) => presentSections(tx, LOCALES);

describe('presentSections', () => {
	it('is empty when nothing is published', async () => {
		await inEmptyPortal(async (tx) => {
			expect(await present(tx)).toEqual(new Set());
		});
	});

	it('counts a published document of any tier, and not a draft', async () => {
		await inEmptyPortal(async (tx) => {
			await insertDocument(tx, 'draft');
			expect(await present(tx)).toEqual(new Set());

			await insertDocument(tx, 'published');
			expect(await present(tx)).toEqual(new Set(['documents']));
		});
	});

	it('has no controls section when every published control does not apply', async () => {
		await inEmptyPortal(async (tx) => {
			const [group] = await tx
				.insert(controlGroup)
				.values({ slug: `presence-${crypto.randomUUID()}` })
				.returning({ id: controlGroup.id });
			await tx
				.insert(controlGroupTranslation)
				.values({ groupId: group!.id, locale: 'en', name: 'Resilience' });
			const add = async (status: string) => {
				const [row] = await tx
					.insert(control)
					.values({
						slug: `presence-${crypto.randomUUID()}`,
						groupId: group!.id,
						status,
						published: true
					})
					.returning({ id: control.id });
				await tx
					.insert(controlTranslation)
					.values({ controlId: row!.id, locale: 'en', title: 'Backups' });
			};

			// The controls page draws no row for this one, so it must not be a section.
			await add('not_applicable');
			expect(await present(tx)).toEqual(new Set());

			await add('implemented');
			expect(await present(tx)).toEqual(new Set(['controls']));
		});
	});

	it('counts each section by its own notion of published', async () => {
		await inEmptyPortal(async (tx) => {
			const [question] = await tx
				.insert(answer)
				.values({
					slug: `presence-${crypto.randomUUID()}`,
					categoryId: await insertAnswerCategory(tx, 'presence'),
					published: true,
					tier: 'public'
				})
				.returning({ id: answer.id });
			await tx
				.insert(answerTranslation)
				.values({ answerId: question!.id, locale: 'en', question: 'Why?', answer: 'Because.' });
			// Scheduled is not live: a future date must not reveal the section early.
			await tx.insert(updatePost).values({
				slug: `presence-future-${crypto.randomUUID()}`,
				kind: 'advisory',
				publishedAt: new Date(Date.now() + 86_400_000)
			});
			expect(await present(tx)).toEqual(new Set(['faq']));

			const [post] = await tx
				.insert(updatePost)
				.values({
					slug: `presence-live-${crypto.randomUUID()}`,
					kind: 'advisory',
					publishedAt: new Date(Date.now() - 86_400_000)
				})
				.returning({ id: updatePost.id });
			await tx
				.insert(updatePostTranslation)
				.values({ postId: post!.id, locale: 'en', title: 'Notice', body: 'Text.' });
			expect(await present(tx)).toEqual(new Set(['faq', 'updates']));
		});
	});

	it('has no section for a record the page could not draw a row for', async () => {
		// Published, but named in no language: every list drops it, so its section
		// in the navigation would open an empty page.
		await inEmptyPortal(async (tx) => {
			const { documentId, categoryId } = await insertDocument(tx, 'published', false);
			expect(await present(tx)).toEqual(new Set());

			// The document alone is not enough: the list also needs its category's name.
			await tx.insert(documentTranslation).values({ documentId, locale: 'en', title: 'A policy' });
			expect(await present(tx)).toEqual(new Set());

			await tx
				.insert(documentCategoryTranslation)
				.values({ categoryId, locale: 'en', name: 'Policies' });
			expect(await present(tx)).toEqual(new Set(['documents']));
		});
	});

	it('answers for the locale asked about, falling back to the default only', async () => {
		await inEmptyPortal(async (tx) => {
			const { documentId, categoryId } = await insertDocument(tx, 'published', false);
			await tx
				.insert(documentTranslation)
				.values({ documentId, locale: 'de', title: 'Eine Richtlinie' });
			await tx
				.insert(documentCategoryTranslation)
				.values({ categoryId, locale: 'de', name: 'Richtlinien' });

			// German only: a page for the German reader, none for an English one,
			// who would be shown neither their own language nor the default.
			expect(await presentSections(tx, { locale: 'de', defaultLocale: 'en' })).toEqual(
				new Set(['documents'])
			);
			expect(await presentSections(tx, { locale: 'en', defaultLocale: 'en' })).toEqual(new Set());
		});
	});
});
