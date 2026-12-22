import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { insertAnswerCategory } from '../helpers/answers';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

const LOCALES = ['de', 'en'];
const PAST = new Date(Date.UTC(2026, 0, 1));

beforeAll(async () => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: LOCALES.join(','),
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins',
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'translation-touch-'))
	});
});

let staffId: string;
const created = {
	documents: [] as string[],
	categories: [] as string[],
	answers: [] as string[],
	answerCategories: [] as string[]
};

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	return { db: getDb(), schema };
}

beforeAll(async () => {
	const { db } = await modules();
	staffId = await seedStaff(db);
});

afterAll(async () => {
	const { db, schema } = await modules();
	// Documents before the categories they reference.
	for (const id of created.documents)
		await db.delete(schema.document).where(eq(schema.document.id, id));
	for (const id of created.categories) {
		await db.delete(schema.documentCategory).where(eq(schema.documentCategory.id, id));
	}
	for (const id of created.answers) await db.delete(schema.answer).where(eq(schema.answer.id, id));
	// After the answers: a category that holds one is RESTRICT.
	for (const id of created.answerCategories) {
		await db.delete(schema.answerCategory).where(eq(schema.answerCategory.id, id));
	}
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

const EDITORS = {
	documents: () => import('../../src/routes/(admin)/admin/documents/[id=uuid]/+page.server'),
	faq: () => import('../../src/routes/(admin)/admin/faq/[id=uuid]/+page.server')
};

/** As the save bar posts it: `_changed` names each changed field. */
async function saveTranslations(
	editor: keyof typeof EDITORS,
	id: string,
	fields: Record<string, string>
) {
	const { actions } = (await EDITORS[editor]()) as unknown as {
		actions: Record<string, (event: unknown) => Promise<unknown>>;
	};
	const form = new FormData();
	for (const [name, value] of Object.entries(fields)) {
		form.set(name, value);
		if (name !== 'expectedUpdatedAt') form.append('_changed', name);
	}
	const event = {
		...fakeRequestEvent({ params: { id }, locals: { staff: { id: staffId } } as never }),
		request: new Request('https://trust.example.com/', { method: 'POST', body: form })
	};
	return (actions.save ?? actions.saveTranslations)!(event);
}

it('moves a document’s date when only its translation changed', async () => {
	const { db, schema } = await modules();
	const slug = `touch-${crypto.randomUUID().slice(0, 8)}`;
	const [category] = await db
		.insert(schema.documentCategory)
		.values({ slug })
		.returning({ id: schema.documentCategory.id });
	created.categories.push(category!.id);
	const [row] = await db
		.insert(schema.document)
		.values({
			slug,
			categoryId: category!.id,
			tier: 'request',
			status: 'published',
			updatedAt: PAST
		})
		.returning({ id: schema.document.id });
	created.documents.push(row!.id);

	expect(
		await saveTranslations('documents', row!.id, {
			expectedUpdatedAt: PAST.toISOString(),
			'title.de': 'Sicherheitskonzept'
		})
	).toEqual({
		saved: true
	});

	const [after] = await db
		.select({ updatedAt: schema.document.updatedAt })
		.from(schema.document)
		.where(eq(schema.document.id, row!.id));
	expect(after!.updatedAt.getTime()).toBeGreaterThan(PAST.getTime());
});

it('moves an answer’s date when only its translation changed', async () => {
	const { db, schema } = await modules();
	const categoryId = await insertAnswerCategory(db, 'touch');
	created.answerCategories.push(categoryId);
	const [row] = await db
		.insert(schema.answer)
		.values({
			slug: `touch-${crypto.randomUUID().slice(0, 8)}`,
			categoryId,
			published: true,
			tier: 'public',
			updatedAt: PAST
		})
		.returning({ id: schema.answer.id });
	created.answers.push(row!.id);

	expect(
		await saveTranslations('faq', row!.id, {
			expectedUpdatedAt: PAST.toISOString(),
			'question.de': 'Wo liegen die Daten?',
			'answer.de': 'In Deutschland.'
		})
	).toEqual({ saved: true });

	const [after] = await db
		.select({ updatedAt: schema.answer.updatedAt })
		.from(schema.answer)
		.where(eq(schema.answer.id, row!.id));
	expect(after!.updatedAt.getTime()).toBeGreaterThan(PAST.getTime());
});
