import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	answer,
	certification,
	control,
	document,
	documentCategory,
	documentFile,
	postureStatement,
	subprocessor,
	updatePost
} from '../../src/lib/server/db/schema';
import { portalLastUpdated } from '../../src/lib/server/content/last-updated';
import { insertAnswerCategory } from '../helpers/answers';
import { seedStaff } from '../setup/fixtures';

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

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.UTC(2026, 0, 1) + days * DAY);

// The answer spans the shared database, so each case empties the portal in a transaction it rolls back.
async function inEmptyPortal(body: (tx: Db) => Promise<void>): Promise<void> {
	await db
		.transaction(async (tx) => {
			await tx.update(document).set({ status: 'draft' });
			await tx.update(certification).set({ published: false });
			await tx.update(control).set({ published: false });
			await tx.update(subprocessor).set({ published: false });
			await tx.update(answer).set({ published: false });
			await tx.update(postureStatement).set({ published: false });
			await tx.update(updatePost).set({ publishedAt: null });
			await body(tx as unknown as Db);
			throw new Rollback();
		})
		.catch((error) => {
			if (!(error instanceof Rollback)) throw error;
		});
}

async function insertDocument(tx: Db, status: 'draft' | 'published', updatedAt: Date) {
	const [category] = await tx
		.insert(documentCategory)
		.values({ slug: `last-updated-${crypto.randomUUID()}` })
		.returning({ id: documentCategory.id });
	const [row] = await tx
		.insert(document)
		.values({
			slug: `last-updated-${crypto.randomUUID()}`,
			categoryId: category!.id,
			tier: 'request',
			status,
			updatedAt
		})
		.returning({ id: document.id });
	return row!.id;
}

describe('portalLastUpdated', () => {
	it('is null when nothing is published', async () => {
		await inEmptyPortal(async (tx) => {
			expect(await portalLastUpdated(tx)).toBeNull();
		});
	});

	it('is the newest change to published content, and ignores drafts and scheduled posts', async () => {
		await inEmptyPortal(async (tx) => {
			await tx.insert(certification).values({
				slug: `last-updated-${crypto.randomUUID()}`,
				framework: 'ISO/IEC 27001:2022',
				issuer: 'Example CERT',
				published: true,
				updatedAt: at(1)
			});
			await insertDocument(tx, 'published', at(3));
			await insertDocument(tx, 'draft', at(30));
			await tx.insert(updatePost).values({
				slug: `last-updated-${crypto.randomUUID()}`,
				kind: 'advisory',
				publishedAt: new Date(Date.now() + DAY)
			});
			expect(await portalLastUpdated(tx)).toEqual(at(3));

			await tx.insert(updatePost).values({
				slug: `last-updated-${crypto.randomUUID()}`,
				kind: 'advisory',
				publishedAt: at(5),
				updatedAt: at(2)
			});
			expect(await portalLastUpdated(tx)).toEqual(at(5));
		});
	});

	type AnswerShape = {
		id: string;
		slug: string;
		updatedAt: string;
		state: { autoSend: boolean; changedSinceReview: boolean };
	};

	async function answerOps(tx: Db) {
		Object.assign(process.env, {
			DATABASE_URL: process.env.TEST_DATABASE_URL,
			BASE_URL: 'https://trust.example.com',
			LOCALES: 'de,en',
			DEFAULT_LOCALE: 'de',
			OIDC_ISSUER: 'https://idp.example.com',
			OIDC_CLIENT_ID: 'trust-center',
			OIDC_CLIENT_SECRET: 'secret',
			OIDC_ADMIN_GROUP: 'trust-center-admins',
			STORAGE_DIR: await mkdtemp(join(tmpdir(), 'last-updated-'))
		});
		const { getOperation } = await import('../../src/lib/server/ops/registry');
		await import('../../src/lib/server/ops/index');
		const { runOperation } = await import('../../src/lib/server/ops/run');
		const actor = {
			kind: 'staff' as const,
			staffId: await seedStaff(tx),
			via: { kind: 'console' as const }
		};
		return async (name: string, input: unknown) =>
			(await runOperation(getOperation(name)!, actor, input, {
				db: tx,
				locale: 'en'
			})) as AnswerShape;
	}

	it("moves for an answer's text, not for its review or its references", async () => {
		await inEmptyPortal(async (tx) => {
			const run = await answerOps(tx);
			const categoryId = await insertAnswerCategory(tx, 'last-updated');
			const translations = (answer: string) => ({
				en: { question: 'Is data encrypted at rest?', answer }
			});

			let current = await run('answers.create', {
				categoryId,
				tier: 'public',
				translations: translations('Yes.')
			});
			current = await run('answers.update', {
				id: current.id,
				expectedUpdatedAt: current.updatedAt,
				slug: current.slug,
				categoryId,
				published: true,
				tier: 'public',
				position: 0,
				ownerStaffId: null,
				reviewIntervalDays: null
			});
			const published = await portalLastUpdated(tx);
			expect(published).not.toBeNull();

			current = await run('answers.mark_reviewed', {
				id: current.id,
				expectedUpdatedAt: current.updatedAt
			});
			current = await run('answers.set_references', {
				id: current.id,
				expectedUpdatedAt: current.updatedAt,
				references: []
			});
			expect(Date.parse(current.updatedAt)).toBeGreaterThan(published!.getTime());
			expect(await portalLastUpdated(tx)).toEqual(published);

			current = await run('answers.set_translations', {
				id: current.id,
				expectedUpdatedAt: current.updatedAt,
				translations: translations('Yes, with AES-256.')
			});
			const edited = await portalLastUpdated(tx);
			expect(edited!.getTime()).toBeGreaterThan(published!.getTime());
		});
	});

	it('does not take a different line break for an edit', async () => {
		await inEmptyPortal(async (tx) => {
			const run = await answerOps(tx);
			const categoryId = await insertAnswerCategory(tx, 'last-updated-breaks');
			const question = 'Is data encrypted at rest?';
			let current = await run('answers.create', {
				categoryId,
				tier: 'request',
				translations: { en: { question, answer: 'Yes.\r\nWith AES-256.' } }
			});
			current = await run('answers.mark_reviewed', {
				id: current.id,
				expectedUpdatedAt: current.updatedAt
			});
			current = await run('answers.set_translations', {
				id: current.id,
				expectedUpdatedAt: current.updatedAt,
				translations: { en: { question, answer: 'Yes.\nWith AES-256.' } }
			});
			expect(current.state).toMatchObject({ changedSinceReview: false });
		});
	});

	it("keeps an answer's approval across publication, tier and category, and dates each change", async () => {
		await inEmptyPortal(async (tx) => {
			const run = await answerOps(tx);
			const categoryId = await insertAnswerCategory(tx, 'last-updated');
			const otherCategoryId = await insertAnswerCategory(tx, 'last-updated-other');
			const question = 'Is data encrypted at rest?';
			const meta = (current: AnswerShape, overrides: Record<string, unknown>) => ({
				id: current.id,
				expectedUpdatedAt: current.updatedAt,
				slug: current.slug,
				categoryId,
				published: true,
				tier: 'public',
				position: 0,
				ownerStaffId: null,
				reviewIntervalDays: null,
				...overrides
			});
			const lastUpdated = async () => (await portalLastUpdated(tx))?.getTime() ?? null;
			const moved = async (before: number | null) => {
				const after = await lastUpdated();
				expect(after).not.toBeNull();
				if (before !== null) expect(after).toBeGreaterThan(before);
				return after;
			};

			let current = await run('answers.create', {
				categoryId,
				tier: 'request',
				translations: { en: { question, answer: 'Yes, with AES-256.' } }
			});
			current = await run('answers.mark_reviewed', {
				id: current.id,
				expectedUpdatedAt: current.updatedAt
			});
			current = await run('answers.update', meta(current, { tier: 'request' }));
			current = await run('answers.set_auto_send', {
				id: current.id,
				expectedUpdatedAt: current.updatedAt,
				approved: true
			});
			expect(current.state).toMatchObject({ autoSend: true, changedSinceReview: false });
			expect(await lastUpdated()).toBeNull();

			current = await run('answers.update', meta(current, {}));
			expect(current.state).toMatchObject({ autoSend: true, changedSinceReview: false });
			let dated = await moved(null);

			current = await run('answers.update', meta(current, { categoryId: otherCategoryId }));
			expect(current.state).toMatchObject({ autoSend: true, changedSinceReview: false });
			dated = await moved(dated);

			current = await run(
				'answers.update',
				meta(current, { categoryId: otherCategoryId, published: false })
			);
			expect(current.state).toMatchObject({ autoSend: false, changedSinceReview: false });
			expect(await lastUpdated()).toBeNull();
			current = await run('answers.update', meta(current, { categoryId: otherCategoryId }));
			expect(current.state).toMatchObject({ autoSend: true, changedSinceReview: false });
			dated = await moved(dated);

			for (const translations of [{ en: { question, answer: 'Yes, with AES-256.' } }, {}]) {
				current = await run('answers.set_translations', {
					id: current.id,
					expectedUpdatedAt: current.updatedAt,
					translations
				});
				expect(current.state).toMatchObject({ autoSend: true, changedSinceReview: false });
				expect(await lastUpdated()).toBe(dated);
			}

			current = await run('answers.set_translations', {
				id: current.id,
				expectedUpdatedAt: current.updatedAt,
				translations: { en: { question, answer: 'Yes, with AES-256!' } }
			});
			expect(current.state).toMatchObject({ autoSend: false, changedSinceReview: true });
			await moved(dated);
		});
	});

	it('counts a new file version of a published document', async () => {
		await inEmptyPortal(async (tx) => {
			const id = await insertDocument(tx, 'published', at(1));
			await tx.insert(documentFile).values({
				documentId: id,
				locale: 'en',
				version: 1,
				storageKey: `last-updated-${crypto.randomUUID()}`,
				sha256: 'a'.repeat(64),
				sizeBytes: 1,
				filename: 'report.pdf',
				contentType: 'application/pdf',
				isCurrent: true,
				createdAt: at(7)
			});
			expect(await portalLastUpdated(tx)).toEqual(at(7));
		});
	});
});
