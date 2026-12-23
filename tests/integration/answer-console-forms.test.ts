import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { variantKey } from '../../src/lib/admin/answers';
import { deleteAnswerCategories, insertAnswerCategory } from '../helpers/answers';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const suffix = randomUUID().slice(0, 8);

let db: Awaited<ReturnType<typeof modules>>['db'];
let staffId: string;
let categoryId: string;
const categories: string[] = [];

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const content = await import('../../src/lib/server/content/answers');
	return { db: getDb(), schema, content };
}

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
	({ db } = await modules());
	staffId = await seedStaff(db);
	categoryId = await newCategory('forms');
});

afterAll(async () => {
	const { schema } = await modules();
	await deleteAnswerCategories(db, categories);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

async function newCategory(name: string) {
	const id = await insertAnswerCategory(db, `${name}-${suffix}`, { names: { de: name } });
	categories.push(id);
	return id;
}

type Fields = [string, string | File][];

function eventFor(id: string, fields: Fields) {
	const body = new FormData();
	for (const [name, value] of fields) body.append(name, value);
	return {
		...fakeRequestEvent({
			params: { id },
			locals: { staff: { id: staffId }, locale: 'de' } as never
		}),
		request: new Request('https://trust.example.com/', { method: 'POST', body })
	} as never;
}

const answered = (result: unknown) => {
	const failure = result as { status?: number; data?: object };
	return failure.data ? { status: failure.status, ...failure.data } : result;
};

describe('the answer editor', () => {
	async function save(id: string, fields: Fields) {
		const { actions } = await import('../../src/routes/(admin)/admin/faq/[id=uuid]/+page.server');
		return answered(await actions.save!(eventFor(id, fields)));
	}

	async function saved(question: string, text = 'Ja.') {
		const { content } = await modules();
		const id = await content.createAnswer(db, { slug: `form-${randomUUID()}`, categoryId });
		await content.setAnswerTranslation(db, id, 'de', { question, answer: text });
		return (await content.getAnswerForAdmin(db, id))!;
	}

	const texts = (question: string, answer: string): Fields => [
		['question.de', question],
		['answer.de', answer],
		['question.en', ''],
		['answer.en', '']
	];

	it('reports an emptied question at the question, not at the phrasings', async () => {
		const item = await saved('Verschlüsselt?');
		const post = (question: string, answer: string) =>
			save(item.id, [
				['expectedUpdatedAt', item.updatedAt.toISOString()],
				['_changed', 'question.de'],
				...texts(question, answer)
			]);
		expect(await post('', 'Ja.')).toEqual({ status: 400, field: 'question', locale: 'de' });
		expect(await post('', '')).toEqual({
			status: 400,
			field: 'question',
			locale: 'de',
			message: 'not-removable'
		});
		expect(await post('Verschlüsselt?', '')).toEqual({
			status: 400,
			field: 'answer',
			locale: 'de'
		});
	});

	it('still reports a phrasing that repeats another at the phrasings', async () => {
		const item = await saved('Protokolliert?');
		expect(
			await save(item.id, [
				['_changed', 'variantQuestion'],
				['variantLocale', 'de'],
				['variantQuestion', 'Loggen Sie?'],
				['variantLocale', 'de'],
				['variantQuestion', 'loggen  sie']
			])
		).toEqual({ status: 400, field: 'variantQuestion' });
	});

	it('takes a phrasing the last save has written already as saved', async () => {
		const { content } = await modules();
		const item = await saved('Gesichert?');
		const one: Fields = [
			['variantLocale', 'de'],
			['variantQuestion', 'Backups?']
		];
		const phrasings = async () =>
			(await content.getAnswerForAdmin(db, item.id))!.variants.map((row) => row.question);

		await save(item.id, [['_changed', 'variantQuestion'], ...one]);
		await save(item.id, [
			['_changed', 'variantQuestion'],
			...one,
			['variantLocale', 'de'],
			['variantQuestion', 'Sicherungen?']
		]);
		expect(await phrasings()).toEqual(['Backups?', 'Sicherungen?']);

		// Removed in the list, and typed again.
		await save(item.id, [
			['_changed', 'variantQuestion'],
			['variant_remove', variantKey({ locale: 'de', question: 'Backups?' })],
			...one
		]);
		expect((await phrasings()).sort()).toEqual(['Backups?', 'Sicherungen?']);
	});

	it('records nothing for an unchanged text stored with carriage returns', async () => {
		const { schema } = await modules();
		const item = await saved('Wie?', 'Erstens.\r\nZweitens.');
		expect(
			await save(item.id, [
				['expectedUpdatedAt', item.updatedAt.toISOString()],
				['slug', item.slug],
				['categoryId', item.categoryId],
				['tier', item.tier],
				...texts('Wie?', 'Erstens.\r\nZweitens.')
			])
		).toEqual({ saved: true });
		expect(
			await db.select().from(schema.auditEvent).where(eq(schema.auditEvent.subjectId, item.id))
		).toEqual([]);
	});
});

describe('the questionnaire import', () => {
	async function preview(file: File, fields: Fields = []) {
		const { actions } = await import('../../src/routes/(admin)/admin/faq/import/+page.server');
		return answered(
			await actions.preview!(eventFor('', [['file', file], ['categoryId', categoryId], ...fields]))
		) as { file: string; values: Record<string, string>; sample: unknown[] };
	}

	async function workbook(...names: string[]) {
		const book = new ExcelJS.Workbook();
		for (const name of names) {
			const sheet = book.addWorksheet(name);
			if (name === 'Cover') sheet.addRow(['Our questionnaire', 'Please read']);
			else {
				sheet.addRow(['Question', 'Note', 'Answer']);
				sheet.addRow([`Sheet ${suffix}?`, 'n', 'Yes.']);
			}
		}
		return new File([await book.xlsx.writeBuffer()], 'q.xlsx', { type: XLSX });
	}

	it('reads the sheet asked for when its name ends in a space', async () => {
		const result = await preview(await workbook('Cover', 'Questions '), [['sheet', 'Questions ']]);
		expect(result.values).toMatchObject({ sheet: 'Questions ', questionColumn: 'A' });
		expect(result.sample).toEqual([{ row: 2, question: `Sheet ${suffix}?`, answer: 'Yes.' }]);
	});

	it.each(['Questions ', ' Questions'])('keeps the columns picked for sheet "%s"', async (name) => {
		const file = await workbook(name);
		const first = await preview(file);
		expect(first.values.answerColumn).toBe('C');
		const second = await preview(file, [
			['_outlineOf', first.file],
			['sheet', name],
			['questionColumn', 'A'],
			['answerColumn', 'B'],
			['skipRows', '1']
		]);
		expect(second.values.answerColumn).toBe('B');
	});
});

it('a category as large as one import can make it is still reordered', async () => {
	const { schema } = await modules();
	const big = await newCategory('big');
	const rows = await db
		.insert(schema.answer)
		.values(
			Array.from({ length: 2000 }, (_, position) => ({
				slug: `big-${suffix}-${position}`,
				categoryId: big,
				position
			}))
		)
		.returning({ id: schema.answer.id });
	const ids = rows.map((row) => row.id);
	const { actions } = await import('../../src/routes/(admin)/admin/faq/+page.server');
	const post = async (order: string[]) =>
		answered(
			await actions.reorder!(
				eventFor('', [
					['categoryId', big],
					...ids.map((id): [string, string] => ['expectedOrder', id]),
					...order.map((id): [string, string] => ['id', id])
				])
			)
		);

	expect(await post([ids[1]!, ids[0]!, ...ids.slice(2)])).toEqual({ saved: true });
	const [first] = await db
		.select({ position: schema.answer.position })
		.from(schema.answer)
		.where(eq(schema.answer.id, ids[1]!));
	expect(first).toEqual({ position: 0 });
	expect(await post([...ids, randomUUID()])).toMatchObject({ field: 'ids', message: 'too-many' });
});
