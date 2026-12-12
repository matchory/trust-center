import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUESTION_MAX } from '../../src/lib/server/ops/content/shared';
import { insertAnswerCategory } from '../helpers/answers';
import { seedStaff } from '../setup/fixtures';

/**
 * `answers.import`: a past questionnaire's rows become unpublished drafts.
 * The cases are the ones a real spreadsheet produces: a question repeated in
 * the file, one the library already holds with the same answer and with
 * another, and rows with nothing in them. None may crash and none may
 * overwrite what the library says.
 */
beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'answer-import-'))
	});
	const { db } = await modules();
	categoryId = await insertAnswerCategory(db, 'answer-import');
	staffId = await seedStaff(db);
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	return { db: getDb(), schema, getOperation, runOperation };
}

let categoryId: string;
let staffId: string;
const suffix = randomUUID().slice(0, 8);

afterAll(async () => {
	const { db, schema } = await modules();
	// The answers before their category (RESTRICT); every one of this file's
	// carries the suffix in its slug or is the category's.
	await db.delete(schema.answer).where(eq(schema.answer.categoryId, categoryId));
	await db.delete(schema.answerCategory).where(eq(schema.answerCategory.id, categoryId));
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

async function run(name: string, input: unknown) {
	const { getOperation, runOperation } = await modules();
	return runOperation(getOperation(name)!, { staffId, via: { kind: 'console' } }, input, {
		locale: 'en'
	});
}

async function existing(question: string, answerText: string, variant?: string) {
	const created = (await run('answers.create', {
		slug: `import-existing-${randomUUID().slice(0, 8)}`,
		categoryId,
		translations: { en: { question, answer: answerText } }
	})) as { id: string };
	if (variant)
		await run('answers.add_variant', { id: created.id, locale: 'en', question: variant });
	return created.id;
}

type Result = {
	created: number;
	duplicate: number;
	conflict: number;
	empty: number;
	conflicts: { row: number; answerId: string; slug: string }[];
};

const importRows = (
	rows: { row: number; question: string; answer: string }[],
	extra: Record<string, unknown> = {}
) =>
	run('answers.import', {
		categoryId,
		locale: 'en',
		rows,
		dryRun: false,
		...extra
	}) as Promise<Result>;

async function counts() {
	const { db, schema } = await modules();
	const answers = await db
		.select({ id: schema.answer.id })
		.from(schema.answer)
		.where(eq(schema.answer.categoryId, categoryId));
	const events = await db
		.select({ id: schema.auditEvent.id })
		.from(schema.auditEvent)
		.where(
			and(eq(schema.auditEvent.actorId, staffId), eq(schema.auditEvent.action, 'answer.created'))
		);
	return { answers: answers.length, events: events.length };
}

describe('answers.import', () => {
	it('sorts rows into created, duplicate, conflict and empty', async () => {
		const same = `Do you encrypt backups ${suffix}?`;
		const differs = `Where is data hosted ${suffix}?`;
		const viaVariant = `Is there a DPO ${suffix}?`;
		const sameId = await existing(same, 'Yes, with AES-256.');
		const differsId = await existing(differs, 'In Frankfurt.');
		const variantId = await existing(`Data protection officer ${suffix}`, 'Yes.', viaVariant);

		const result = await importRows([
			{ row: 2, question: `Do you log access ${suffix}?`, answer: 'Yes, for a year.' },
			// Same question as the library's, case and spacing aside; same answer
			// but for whitespace: nothing to import, nothing to flag.
			{ row: 3, question: same.toUpperCase().replace(' ', '  '), answer: 'Yes,  with\nAES-256. ' },
			// The library says something else: reported, never overwritten.
			{ row: 4, question: differs, answer: 'On premises.' },
			// A phrasing the library knows as a variant, with another answer.
			{ row: 5, question: viaVariant, answer: 'No.' },
			{ row: 6, question: '', answer: 'An answer to nothing.' },
			{ row: 7, question: `Unanswered ${suffix}?`, answer: '' },
			// A repeat inside the file, whatever its answer.
			{ row: 8, question: `do you log access ${suffix}`, answer: 'Something else.' }
		]);

		expect(result).toMatchObject({ created: 1, duplicate: 2, conflict: 2, empty: 2 });
		expect(result.conflicts.map((c) => [c.row, c.answerId])).toEqual([
			[4, differsId],
			[5, variantId]
		]);

		const { db, schema } = await modules();
		const [kept] = await db
			.select({ answer: schema.answerTranslation.answer })
			.from(schema.answerTranslation)
			.where(eq(schema.answerTranslation.answerId, differsId));
		expect(kept!.answer).toBe('In Frankfurt.');
		const [untouched] = await db.select().from(schema.answer).where(eq(schema.answer.id, sameId));
		expect(untouched).toBeDefined();
	});

	it('creates unpublished drafts at the given tier, in the row locale, with an imported event', async () => {
		const question = `Do you pen-test ${suffix}?`;
		const result = await importRows([{ row: 2, question, answer: 'Yearly.' }], { tier: 'nda' });
		expect(result.created).toBe(1);

		const { db, schema } = await modules();
		const [row] = await db
			.select({
				id: schema.answer.id,
				slug: schema.answer.slug,
				published: schema.answer.published,
				tier: schema.answer.tier,
				locale: schema.answerTranslation.locale,
				question: schema.answerTranslation.question,
				answer: schema.answerTranslation.answer
			})
			.from(schema.answer)
			.innerJoin(schema.answerTranslation, eq(schema.answerTranslation.answerId, schema.answer.id))
			.where(
				and(
					eq(schema.answer.categoryId, categoryId),
					eq(schema.answerTranslation.question, question)
				)
			);
		// English is not the default locale; the slug is still made from the
		// question it was imported with.
		expect(row).toMatchObject({
			slug: `do-you-pen-test-${suffix}`,
			published: false,
			tier: 'nda',
			locale: 'en',
			answer: 'Yearly.'
		});
		const [event] = await db
			.select({ meta: schema.auditEvent.meta })
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'answer.created'),
					eq(schema.auditEvent.subjectId, row!.id)
				)
			);
		expect(event!.meta).toMatchObject({ imported: true, tier: 'nda' });
	});

	it('gives two questions with one address two slugs', async () => {
		const result = await importRows([
			{ row: 1, question: `Backup-plan ${suffix}`, answer: 'A.' },
			{ row: 2, question: `Backup plan ${suffix}`, answer: 'B.' }
		]);
		expect(result.created).toBe(2);
		const { db, schema } = await modules();
		const slugs = await db
			.select({ slug: schema.answer.slug })
			.from(schema.answer)
			.where(like(schema.answer.slug, `backup-plan-${suffix}%`));
		expect(slugs.map((s) => s.slug).sort()).toEqual([
			`backup-plan-${suffix}`,
			`backup-plan-${suffix}-2`
		]);
	});

	it('dryRun reports the same result and writes nothing', async () => {
		const existingId = await existing(`Dry existing ${suffix}?`, 'Yes.');
		const rows = [
			{ row: 1, question: `Dry new ${suffix}?`, answer: 'One.' },
			{ row: 2, question: `dry new ${suffix}`, answer: 'Repeat.' },
			{ row: 3, question: `Dry existing ${suffix}?`, answer: 'No.' },
			{ row: 4, question: '', answer: 'x' }
		];
		const before = await counts();
		const dry = (await run('answers.import', {
			categoryId,
			locale: 'en',
			rows,
			dryRun: true
		})) as Result;
		expect(await counts()).toEqual(before);

		expect(dry).toMatchObject({ created: 1, duplicate: 1, conflict: 1, empty: 1 });
		expect(dry.conflicts).toEqual([
			{ row: 3, answerId: existingId, slug: expect.stringContaining('import-existing-') }
		]);

		// And the real run agrees with what the check said.
		expect(await importRows(rows)).toEqual(dry);
		expect((await counts()).answers).toBe(before.answers + 1);
	});

	it('names the answer whose canonical question it is, not one it is a variant of', async () => {
		const question = `Do you run a bug bounty ${suffix}?`;
		const canonicalId = await existing(question, 'Yes, on a public platform.');
		// Another answer holds the same question as a variant; loaded last, it
		// once decided which answer a row was compared with.
		const otherId = await existing(`Security research programme ${suffix}`, 'No.', question);

		const same = await importRows([{ row: 2, question, answer: 'Yes, on a public platform.' }], {
			dryRun: true
		});
		expect(same).toMatchObject({ duplicate: 1, conflict: 0 });
		const differs = await importRows([{ row: 2, question, answer: 'Not yet.' }], { dryRun: true });
		expect(differs.conflicts).toEqual([expect.objectContaining({ answerId: canonicalId })]);
		expect(differs.conflicts[0]?.answerId).not.toBe(otherId);
	});

	it('refuses 2001 rows, a NUL, a locale nobody enabled and a category that does not exist', async () => {
		const { runOperation, getOperation } = await modules();
		const refusal = async (input: Record<string, unknown>) => {
			try {
				await runOperation(
					getOperation('answers.import')!,
					{ staffId, via: { kind: 'console' } },
					{
						categoryId,
						locale: 'en',
						dryRun: true,
						rows: [{ row: 1, question: 'q', answer: 'a' }],
						...input
					}
				);
			} catch (error) {
				return error as { code: string; field?: string };
			}
			throw new Error('expected a refusal');
		};
		const many = Array.from({ length: 2001 }, (_, i) => ({
			row: i + 1,
			question: `q${i}`,
			answer: 'a'
		}));
		expect(await refusal({ rows: many })).toMatchObject({
			code: 'invalid',
			field: 'rows',
			reason: 'too_many'
		});
		expect(
			await refusal({ rows: [{ row: 1, question: 'q'.repeat(QUESTION_MAX + 1), answer: 'a' }] })
		).toMatchObject({ code: 'invalid', field: 'rows.0.question', reason: 'too_long' });
		expect(await refusal({ locale: 'fr' })).toMatchObject({ code: 'invalid', field: 'locale' });
		// A NUL from a csv is refused as input, not left to fault in Postgres.
		expect(
			await refusal({ dryRun: false, rows: [{ row: 1, question: 'q\u0000', answer: 'a' }] })
		).toMatchObject({ code: 'invalid', field: 'rows.0.question', reason: 'nul' });
		expect(await refusal({ categoryId: randomUUID() })).toMatchObject({
			code: 'invalid',
			field: 'categoryId'
		});
	});

	it('is an operation an agent may run without confirmation', async () => {
		const { getOperation } = await modules();
		expect(getOperation('answers.import')!.agent).toBe('allowed');
	});
});
