import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The answer category operations (operations spec §Operations): the console's
 * actions, one to one, so their audit events are the console's events, plus
 * the concurrency check and the agent modes the console never needed.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-answer-categories-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	return { db: getDb(), schema, getOperation, runOperation };
}

const staff: string[] = [];
const categories: string[] = [];
const answers: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	// Answers go first: the file deletes only what it created, and a category
	// with answers cannot be deleted (RESTRICT). Translations cascade.
	if (answers.length > 0) {
		await db.delete(schema.answer).where(inArray(schema.answer.id, answers));
	}
	if (categories.length > 0) {
		await db.delete(schema.answerCategory).where(inArray(schema.answerCategory.id, categories));
	}
	if (staff.length > 0)
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
});

async function person(): Promise<string> {
	const { db } = await modules();
	const id = await seedStaff(db);
	staff.push(id);
	return id;
}

const inConsole = (staffId: string) => ({
	kind: 'staff' as const,
	staffId,
	via: { kind: 'console' as const }
});
type Actor = ReturnType<typeof inConsole>;

async function run(name: string, actor: Actor, input: unknown) {
	const { getOperation, runOperation } = await modules();
	const op = getOperation(name);
	if (!op) throw new Error(`no operation ${name}`);
	return runOperation(op, actor, input, { locale: 'en' });
}

async function caught(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error('expected a refusal');
}

type AdminCategory = {
	id: string;
	slug: string;
	position: number;
	names: Record<string, string>;
	updatedAt: string;
};

async function newCategory(
	actor: Actor,
	translations: Record<string, Record<string, string>> = { de: { name: 'Verträge' } }
) {
	const created = (await run('answer_categories.create', actor, {
		slug: `ops-acat-${randomUUID().slice(0, 8)}`,
		translations
	})) as AdminCategory;
	categories.push(created.id);
	return created;
}

async function current(actor: Actor, id: string) {
	const list = (await run('answer_categories.list', actor, {})) as AdminCategory[];
	return list.find((category) => category.id === id)!;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

async function addAnswer(categoryId: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.insert(schema.answer)
		.values({
			slug: `ops-acat-answer-${randomUUID().slice(0, 8)}`,
			categoryId,
			tier: 'public',
			published: true
		})
		.returning({ id: schema.answer.id });
	answers.push(row!.id);
	return row!.id;
}

describe('answer category operations', () => {
	it('create without a position puts the category first, as the console does', async () => {
		const id = await person();
		expect(await newCategory(inConsole(id))).toMatchObject({ position: 0 });
	});

	it('create writes answer_category.created with the console meta and the names', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id), {
			de: { name: 'Verträge' },
			en: { name: 'Contracts' }
		});

		expect(created).toMatchObject({ position: 0, names: { de: 'Verträge', en: 'Contracts' } });
		const [event] = await events('answer_category.created', created.id);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'answer_category',
			meta: { slug: created.slug, name: 'Verträge' }
		});
	});

	it('create without a default-locale name is invalid naming the locale', async () => {
		const id = await person();
		const { db, schema } = await modules();
		const slug = `ops-acat-${randomUUID().slice(0, 8)}`;
		expect(
			await caught(
				run('answer_categories.create', inConsole(id), {
					slug,
					position: 0,
					translations: { de: { name: '  ' }, en: { name: 'Contracts' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'name', locale: 'de' });
		const rows = await db
			.select({ id: schema.answerCategory.id })
			.from(schema.answerCategory)
			.where(eq(schema.answerCategory.slug, slug));
		expect(rows).toHaveLength(0);
	});

	it('create with a taken slug is a conflict on slug', async () => {
		const id = await person();
		const first = await newCategory(inConsole(id));
		expect(
			await caught(
				run('answer_categories.create', inConsole(id), {
					slug: first.slug,
					position: 0,
					translations: { de: { name: 'Doppelt' } }
				})
			)
		).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	it('update writes answer_category.updated and the names', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));

		const updated = (await run('answer_categories.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			position: 3,
			translations: { de: { name: 'Zertifikate' }, en: { name: '' } }
		})) as AdminCategory;

		expect(updated).toMatchObject({ position: 3, names: { de: 'Zertifikate' } });
		const [event] = await events('answer_category.updated', created.id);
		expect(event).toMatchObject({ actorId: id, subjectType: 'answer_category' });
		expect(event!.meta).toEqual({ name: 'Zertifikate' });
	});

	it('update without a default-locale name is invalid naming the locale and changes nothing', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));
		expect(
			await caught(
				run('answer_categories.update', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { de: { name: '' }, en: { name: 'Contracts' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'name', locale: 'de' });
		expect((await current(inConsole(id), created.id)).names).toEqual({ de: 'Verträge' });
		expect(await events('answer_category.updated', created.id)).toHaveLength(0);
	});

	it('an update without position keeps the position', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));
		const set = (await run('answer_categories.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			position: 7,
			translations: { de: { name: 'Verträge' } }
		})) as AdminCategory;
		const kept = (await run('answer_categories.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: set.updatedAt,
			translations: { de: { name: 'Vereinbarungen' } }
		})) as AdminCategory;
		expect(kept.position).toBe(7);
	});

	it('stale expectedUpdatedAt is a conflict and writes nothing', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));
		await run('answer_categories.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			position: 1,
			translations: { de: { name: 'Verträge' } }
		});

		expect(
			await caught(
				run('answer_categories.update', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					position: 9,
					translations: { de: { name: 'Verträge' } }
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('answer_category.updated', created.id)).toHaveLength(1);
		expect((await current(inConsole(id), created.id)).position).toBe(1);
	});

	it('update of a category that is gone is not_found', async () => {
		const id = await person();
		expect(
			await caught(
				run('answer_categories.update', inConsole(id), {
					id: randomUUID(),
					expectedUpdatedAt: new Date().toISOString(),
					translations: { de: { name: 'Weg' } }
				})
			)
		).toMatchObject({ code: 'not_found' });
	});

	it('refuses to delete a category with answers, and its answers stay', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const created = await newCategory(inConsole(id));
		const answerId = await addAnswer(created.id);

		expect(
			await caught(run('answer_categories.delete', inConsole(id), { id: created.id }))
		).toMatchObject({ code: 'precondition', field: 'id' });

		expect(await current(inConsole(id), created.id)).toBeDefined();
		const kept = await db
			.select({ id: schema.answer.id })
			.from(schema.answer)
			.where(eq(schema.answer.id, answerId));
		expect(kept).toHaveLength(1);
		expect(await events('answer_category.deleted', created.id)).toHaveLength(0);
	});

	it('delete of an empty category writes answer_category.deleted', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));

		expect(await run('answer_categories.delete', inConsole(id), { id: created.id })).toEqual({
			deleted: true
		});
		expect(await events('answer_category.deleted', created.id)).toHaveLength(1);
		expect(
			((await run('answer_categories.list', inConsole(id), {})) as AdminCategory[]).some(
				(category) => category.id === created.id
			)
		).toBe(false);
	});

	it('a second delete is not_found and writes nothing', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));
		await run('answer_categories.delete', inConsole(id), { id: created.id });

		expect(
			await caught(run('answer_categories.delete', inConsole(id), { id: created.id }))
		).toMatchObject({ code: 'not_found' });
		expect(await events('answer_category.deleted', created.id)).toHaveLength(1);
	});

	it('an agent may run every category operation without confirmation', async () => {
		const { getOperation } = await modules();
		for (const name of ['list', 'create', 'update', 'delete']) {
			expect(getOperation(`answer_categories.${name}`)?.agent).toBe('allowed');
		}
	});

	// What Postgres would refuse, or store without limit, is refused before it
	// is asked (see controls.update).
	it('a position outside the column is invalid on create and on update', async () => {
		const id = await person();
		expect(
			await caught(
				run('answer_categories.create', inConsole(id), {
					slug: `ops-bound-${randomUUID().slice(0, 8)}`,
					position: 3_000_000_000,
					translations: { de: { name: 'Zugriff' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'position' });

		const created = await newCategory(inConsole(id));
		expect(
			await caught(
				run('answer_categories.update', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					position: -3_000_000_000,
					translations: {}
				})
			)
		).toMatchObject({ code: 'invalid', field: 'position' });
	});
});

// The portal's FAQ hides a category with no name in the reader's or default
// locale, while presence and search count its answers: the default name is
// what keeps them in agreement.
describe('the FAQ heading', () => {
	it("follows the reader's locale", async () => {
		const { db, schema } = await modules();
		const id = await person();
		const created = await newCategory(inConsole(id), {
			de: { name: 'Sicherheit' },
			en: { name: 'Security' }
		});
		const answerId = await addAnswer(created.id);
		await db.insert(schema.answerTranslation).values({
			answerId,
			locale: 'de',
			question: 'Frage?',
			answer: 'Antwort.'
		});
		const { listPublicAnswers } = await import('../../src/lib/server/content/answers');

		const english = await listPublicAnswers(db, { locale: 'en', defaultLocale: 'de' });
		expect(english.find((group) => group.slug === created.slug)?.name).toBe('Security');
		const german = await listPublicAnswers(db, { locale: 'de', defaultLocale: 'de' });
		expect(german.find((group) => group.slug === created.slug)?.name).toBe('Sicherheit');
	});
});

// The console names things, it does not slug them (12 Dec 2026): a category
// is created from its name, and its events name it.
describe('a answer category is named by its name', () => {
	const unique = () => `Verträge ${randomUUID().slice(0, 8)}`;
	const create = (actor: Actor, translations: Record<string, Record<string, string>>) =>
		run('answer_categories.create', actor, { translations }) as Promise<AdminCategory>;

	it('a create with no slug makes the slug from the default-locale name', async () => {
		const id = await person();
		const name = unique();
		const created = await create(inConsole(id), {
			de: { name },
			en: { name: `Contracts ${name.slice(-8)}` }
		});
		categories.push(created.id);

		expect(created.slug).toBe(`vertrage-${name.slice(-8)}`);
		const [event] = await events('answer_category.created', created.id);
		expect(event?.meta).toEqual({ slug: created.slug, name });
	});

	it('a second category with the same name gets the next free slug', async () => {
		const id = await person();
		const name = unique();
		const first = await create(inConsole(id), { de: { name } });
		const second = await create(inConsole(id), { de: { name } });
		categories.push(first.id, second.id);

		expect(second.slug).toBe(`${first.slug}-2`);
	});

	it('a create with neither a slug nor a name is invalid on slug', async () => {
		const id = await person();
		expect(await caught(create(inConsole(id), {}))).toMatchObject({
			code: 'invalid',
			field: 'slug'
		});
	});

	it('the delete event names the category as it read', async () => {
		const id = await person();
		const name = unique();
		const created = await create(inConsole(id), { de: { name } });
		categories.push(created.id);

		await run('answer_categories.delete', inConsole(id), { id: created.id });
		const [event] = await events('answer_category.deleted', created.id);
		expect(event?.meta).toEqual({ name });
	});
});
