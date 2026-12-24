import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	answer,
	certification,
	certificationTranslation,
	control,
	controlGroup,
	controlGroupTranslation,
	controlTranslation,
	document,
	documentCategory,
	documentFile,
	postureStatement,
	postureStatementTranslation,
	subprocessor,
	subprocessorTranslation,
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
const ENABLED = { locales: ['de', 'en'] };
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

async function insertDocument(tx: Db, status: 'draft' | 'published', contentChangedAt: Date) {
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
			contentChangedAt
		})
		.returning({ id: document.id });
	return row!.id;
}

describe('portalLastUpdated', () => {
	it('is null when nothing is published', async () => {
		await inEmptyPortal(async (tx) => {
			expect(await portalLastUpdated(tx, ENABLED)).toBeNull();
		});
	});

	it('is the newest change to published content, and ignores drafts and scheduled posts', async () => {
		await inEmptyPortal(async (tx) => {
			await tx.insert(certification).values({
				slug: `last-updated-${crypto.randomUUID()}`,
				framework: 'ISO/IEC 27001:2022',
				issuer: 'Example CERT',
				published: true,
				contentChangedAt: at(1)
			});
			await insertDocument(tx, 'published', at(3));
			await insertDocument(tx, 'draft', at(30));
			await tx.insert(updatePost).values({
				slug: `last-updated-${crypto.randomUUID()}`,
				kind: 'advisory',
				publishedAt: new Date(Date.now() + DAY)
			});
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(3));

			await tx.insert(updatePost).values({
				slug: `last-updated-${crypto.randomUUID()}`,
				kind: 'advisory',
				publishedAt: at(5),
				updatedAt: at(2)
			});
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(5));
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
				ownerStaffId: null,
				reviewIntervalDays: null
			});
			const published = await portalLastUpdated(tx, ENABLED);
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
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(published);

			current = await run('answers.set_translations', {
				id: current.id,
				expectedUpdatedAt: current.updatedAt,
				translations: translations('Yes, with AES-256.')
			});
			const edited = await portalLastUpdated(tx, ENABLED);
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
				ownerStaffId: null,
				reviewIntervalDays: null,
				...overrides
			});
			const lastUpdated = async () => (await portalLastUpdated(tx, ENABLED))?.getTime() ?? null;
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
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(7));
		});
	});
	it('counts a published certification only where some enabled locale has its scope', async () => {
		await inEmptyPortal(async (tx) => {
			await insertDocument(tx, 'published', at(1));
			const [row] = await tx
				.insert(certification)
				.values({
					slug: `last-updated-${crypto.randomUUID()}`,
					framework: 'ISO/IEC 27001:2022',
					published: true,
					contentChangedAt: at(4)
				})
				.returning({ id: certification.id });
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(1));

			await tx
				.insert(certificationTranslation)
				.values({ certificationId: row!.id, locale: 'fr', scope: 'Exploitation' });
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(1));

			await tx
				.insert(certificationTranslation)
				.values({ certificationId: row!.id, locale: 'en', scope: 'Operations' });
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(4));
		});
	});

	it('moves with what a certification shows and says, not with its owner', async () => {
		await inEmptyPortal(async (tx) => {
			const run = await answerOps(tx);
			const [row] = await tx
				.insert(certification)
				.values({
					slug: `last-updated-${crypto.randomUUID()}`,
					framework: 'ISO/IEC 27001:2022',
					published: true,
					contentChangedAt: at(1)
				})
				.returning();
			await tx
				.insert(certificationTranslation)
				.values({ certificationId: row!.id, locale: 'en', scope: 'Operations' });
			let version = row!.updatedAt.toISOString();
			const save = async (name: string, input: Record<string, unknown>) => {
				({ updatedAt: version } = await run(name, {
					id: row!.id,
					expectedUpdatedAt: version,
					...input
				}));
			};
			const fields = {
				slug: row!.slug,
				framework: row!.framework,
				issuer: null,
				published: true,
				certificateDocumentId: null,
				ownerStaffId: await seedStaff(tx),
				reviewIntervalDays: null,
				validFrom: null,
				validUntil: null
			};

			await save('certifications.update', fields);
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(1));

			await save('certifications.update', { ...fields, validUntil: '2030-01-01' });
			const dated = await portalLastUpdated(tx, ENABLED);
			expect(dated!.getTime()).toBeGreaterThan(at(1).getTime());

			await tx
				.update(certification)
				.set({ contentChangedAt: at(1) })
				.where(eq(certification.id, row!.id));
			await save('certifications.set_translations', {
				translations: { en: { scope: 'All operations' } }
			});
			expect((await portalLastUpdated(tx, ENABLED))!.getTime()).toBeGreaterThan(at(1).getTime());
		});
	});

	it('moves with what a control or a subprocessor shows, not with its owner or interval', async () => {
		await inEmptyPortal(async (tx) => {
			const run = await answerOps(tx);
			const ownerStaffId = await seedStaff(tx);
			const evidence = await insertDocument(tx, 'draft', at(1));
			const suffix = crypto.randomUUID();
			const [group] = await tx
				.insert(controlGroup)
				.values({ slug: `last-updated-${suffix}` })
				.returning();
			await tx
				.insert(controlGroupTranslation)
				.values({ groupId: group!.id, locale: 'en', name: 'Group' });
			const [shown] = await tx
				.insert(control)
				.values({
					slug: `last-updated-${suffix}`,
					groupId: group!.id,
					status: 'implemented',
					published: true
				})
				.returning();
			await tx
				.insert(controlTranslation)
				.values({ controlId: shown!.id, locale: 'en', title: 'Control' });
			const vendor = {
				slug: `last-updated-${suffix}`,
				name: 'Acme',
				legalEntity: 'Acme GmbH',
				country: 'DE',
				region: 'EU',
				published: true
			};
			const [listed] = await tx.insert(subprocessor).values(vendor).returning();
			await tx.insert(subprocessorTranslation).values({
				subprocessorId: listed!.id,
				locale: 'en',
				purpose: 'x',
				dataCategories: 'y'
			});

			const kinds = [
				{
					name: 'controls',
					table: control,
					id: shown!.id,
					fields: {
						slug: shown!.slug,
						groupId: group!.id,
						status: 'implemented',
						published: true,
						evidence: [] as string[]
					},
					visible: [{ status: 'in_progress' }, { evidence: [evidence] }, { evidence: [] }],
					text: { title: 'Changed' }
				},
				{
					name: 'subprocessors',
					table: subprocessor,
					id: listed!.id,
					fields: {
						...vendor,
						domain: null,
						hostingProvider: null,
						dpaUrl: null,
						startedAt: null,
						endedAt: null
					},
					visible: [{ region: 'Frankfurt' }, { startedAt: '2026-01-01' }],
					text: { purpose: 'Changed', dataCategories: 'y' }
				}
			];
			const reset = async () => {
				for (const table of [control, subprocessor]) {
					await tx.update(table).set({ contentChangedAt: at(1) });
				}
			};

			for (const { name, table, id, fields, visible, text } of kinds) {
				const save = async (op: string, input: Record<string, unknown>) => {
					const [row] = await tx.select().from(table).where(eq(table.id, id));
					await reset();
					await run(`${name}.${op}`, {
						id,
						expectedUpdatedAt: row!.updatedAt.toISOString(),
						...input
					});
					return (await portalLastUpdated(tx, ENABLED))!.getTime();
				};
				let current: Record<string, unknown> = {
					...fields,
					ownerStaffId,
					reviewIntervalDays: 90
				};
				expect(await save('update', current), `${name} owner`).toBe(at(1).getTime());
				for (const change of visible) {
					current = { ...current, ...change };
					expect(await save('update', current), JSON.stringify(change)).toBeGreaterThan(
						at(1).getTime()
					);
				}
				expect(await save('set_translations', { translations: { en: text } })).toBeGreaterThan(
					at(1).getTime()
				);
			}
		});
	});

	it('counts a published subprocessor only where some enabled locale lists it', async () => {
		await inEmptyPortal(async (tx) => {
			await insertDocument(tx, 'published', at(1));
			const [row] = await tx
				.insert(subprocessor)
				.values({
					slug: `last-updated-${crypto.randomUUID()}`,
					name: 'Acme',
					legalEntity: 'Acme GmbH',
					country: 'DE',
					region: 'EU',
					published: true,
					contentChangedAt: at(4)
				})
				.returning({ id: subprocessor.id });
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(1));

			await tx
				.insert(subprocessorTranslation)
				.values({ subprocessorId: row!.id, locale: 'fr', purpose: 'x', dataCategories: 'y' });
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(1));

			await tx
				.insert(subprocessorTranslation)
				.values({ subprocessorId: row!.id, locale: 'en', purpose: 'x', dataCategories: 'y' });
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(4));
		});
	});

	it('counts a posture statement only where it has text, and dates a change of the home page', async () => {
		await inEmptyPortal(async (tx) => {
			await insertDocument(tx, 'published', at(1));
			const statement = async (slug: string, published: boolean, text: boolean) => {
				const [row] = await tx
					.insert(postureStatement)
					.values({ slug: `${slug}-${crypto.randomUUID()}`, published, updatedAt: at(2) })
					.returning({ id: postureStatement.id });
				if (text) {
					await tx
						.insert(postureStatementTranslation)
						.values({ statementId: row!.id, locale: 'de', label: slug, statement: slug });
				}
				return row!.id;
			};
			const silent = await statement('silent', true, false);
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(1));
			await tx
				.update(postureStatement)
				.set({ updatedAt: at(3) })
				.where(eq(postureStatement.id, silent));
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(1));

			const a = await statement('a', true, true);
			const b = await statement('b', true, true);
			await statement('c', false, true);
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(2));

			// Other files' rows too: a reorder names every statement.
			const all = await tx
				.select({ id: postureStatement.id, published: postureStatement.published })
				.from(postureStatement)
				.orderBy(postureStatement.position, postureStatement.slug);
			const shown = all.filter((row) => row.published).map((row) => row.id);
			const hidden = all.filter((row) => !row.published).map((row) => row.id);
			const run = await answerOps(tx);

			await run('posture.reorder', { shown, hidden: [...hidden].reverse() });
			expect(await portalLastUpdated(tx, ENABLED)).toEqual(at(2));

			const before = Date.now();
			const swapped = shown.map((id) => (id === a ? b : id === b ? a : id));
			await run('posture.reorder', { shown: swapped, hidden: [...hidden].reverse() });
			const dated = await portalLastUpdated(tx, ENABLED);
			expect(dated!.getTime()).toBeGreaterThanOrEqual(before - 1000);
			const [versionA] = await tx
				.select({ updatedAt: postureStatement.updatedAt })
				.from(postureStatement)
				.where(eq(postureStatement.id, a));
			expect(versionA!.updatedAt).toEqual(at(2));
		});
	});
});
