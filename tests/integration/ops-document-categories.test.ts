import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The document category operations (operations spec §Operations): the console's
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-categories-'))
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
const documents: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	// Documents go first, whatever category they sit in: the file deletes only
	// what it created, and a category's cascade must not be what removes them.
	// Their files cascade from the document.
	if (documents.length > 0) {
		await db.delete(schema.document).where(inArray(schema.document.id, documents));
	}
	if (categories.length > 0) {
		await db.delete(schema.documentCategory).where(inArray(schema.documentCategory.id, categories));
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
	const created = (await run('document_categories.create', actor, {
		slug: `ops-cat-${randomUUID().slice(0, 8)}`,
		translations
	})) as AdminCategory;
	categories.push(created.id);
	return created;
}

async function current(actor: Actor, id: string) {
	const list = (await run('document_categories.list', actor, {})) as AdminCategory[];
	return list.find((category) => category.id === id)!;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

async function addDocument(categoryId: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.insert(schema.document)
		.values({
			slug: `ops-cat-doc-${randomUUID().slice(0, 8)}`,
			categoryId,
			tier: 'public',
			status: 'published'
		})
		.returning({ id: schema.document.id });
	documents.push(row!.id);
	await db.insert(schema.documentFile).values({
		documentId: row!.id,
		locale: 'de',
		version: 1,
		storageKey: `ops-cat-${randomUUID()}`,
		sha256: 'a'.repeat(64),
		sizeBytes: 1,
		filename: 'a.pdf',
		contentType: 'application/pdf',
		isCurrent: true
	});
	return row!.id;
}

describe('document category operations', () => {
	it('a new category goes after every other, whatever position it is sent', async () => {
		const id = await person();
		const first = await newCategory(inConsole(id));
		const second = (await run('document_categories.create', inConsole(id), {
			position: 0,
			translations: { de: { name: `Zweite ${randomUUID().slice(0, 8)}` } }
		})) as AdminCategory;
		categories.push(second.id);
		expect(second.position).toBe(first.position + 1);
	});

	it('create writes document_category.created with the console meta and the names', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id), {
			de: { name: 'Verträge' },
			en: { name: 'Contracts' }
		});

		expect(created).toMatchObject({ names: { de: 'Verträge', en: 'Contracts' } });
		const [event] = await events('document_category.created', created.id);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'document_category',
			meta: { slug: created.slug, name: 'Verträge' }
		});
	});

	it('create without a default-locale name is invalid naming the locale', async () => {
		const id = await person();
		const { db, schema } = await modules();
		const slug = `ops-cat-${randomUUID().slice(0, 8)}`;
		expect(
			await caught(
				run('document_categories.create', inConsole(id), {
					slug,
					position: 0,
					translations: { de: { name: '  ' }, en: { name: 'Contracts' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'name', locale: 'de' });
		const rows = await db
			.select({ id: schema.documentCategory.id })
			.from(schema.documentCategory)
			.where(eq(schema.documentCategory.slug, slug));
		expect(rows).toHaveLength(0);
	});

	it('create with a taken slug is a conflict on slug', async () => {
		const id = await person();
		const first = await newCategory(inConsole(id));
		expect(
			await caught(
				run('document_categories.create', inConsole(id), {
					slug: first.slug,
					position: 0,
					translations: { de: { name: 'Doppelt' } }
				})
			)
		).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	it('update writes document_category.updated and the names', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));

		const updated = (await run('document_categories.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: { de: { name: 'Zertifikate' }, en: { name: '' } }
		})) as AdminCategory;

		expect(updated).toMatchObject({ names: { de: 'Zertifikate' } });
		const [event] = await events('document_category.updated', created.id);
		expect(event).toMatchObject({ actorId: id, subjectType: 'document_category' });
		expect(event!.meta).toEqual({ name: 'Zertifikate' });
	});

	it('update without a default-locale name is invalid naming the locale and changes nothing', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));
		expect(
			await caught(
				run('document_categories.update', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { de: { name: '' }, en: { name: 'Contracts' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'name', locale: 'de' });
		expect((await current(inConsole(id), created.id)).names).toEqual({ de: 'Verträge' });
		expect(await events('document_category.updated', created.id)).toHaveLength(0);
	});

	it("update ignores a position it is sent: the order is document_categories.reorder's", async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));
		const updated = (await run('document_categories.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			position: 7,
			translations: { de: { name: 'Zugriff' } }
		})) as AdminCategory;
		expect(updated.position).toBe(created.position);
	});

	it('stale expectedUpdatedAt is a conflict and writes nothing', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));
		await run('document_categories.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: { de: { name: 'Verträge' } }
		});

		expect(
			await caught(
				run('document_categories.update', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { de: { name: 'Verträge' } }
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('document_category.updated', created.id)).toHaveLength(1);
		expect((await current(inConsole(id), created.id)).updatedAt).not.toBe(created.updatedAt);
	});

	it('update of a category that is gone is not_found', async () => {
		const id = await person();
		expect(
			await caught(
				run('document_categories.update', inConsole(id), {
					id: randomUUID(),
					expectedUpdatedAt: new Date().toISOString(),
					translations: { de: { name: 'Weg' } }
				})
			)
		).toMatchObject({ code: 'not_found' });
	});

	it('delete refuses a category with documents, and its documents and their files stay', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const created = await newCategory(inConsole(id));
		const documentId = await addDocument(created.id);

		expect(
			await caught(run('document_categories.delete', inConsole(id), { id: created.id }))
		).toMatchObject({ code: 'precondition', field: 'id' });

		expect(await current(inConsole(id), created.id)).toBeDefined();
		const kept = await db
			.select({ id: schema.document.id })
			.from(schema.document)
			.where(eq(schema.document.id, documentId));
		expect(kept).toHaveLength(1);
		const files = await db
			.select({ id: schema.documentFile.id })
			.from(schema.documentFile)
			.where(eq(schema.documentFile.documentId, documentId));
		expect(files).toHaveLength(1);
		expect(await events('document_category.deleted', created.id)).toHaveLength(0);
	});

	it('delete of an empty category writes document_category.deleted', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));

		expect(await run('document_categories.delete', inConsole(id), { id: created.id })).toEqual({
			deleted: true
		});
		expect(await events('document_category.deleted', created.id)).toHaveLength(1);
		expect(
			((await run('document_categories.list', inConsole(id), {})) as AdminCategory[]).some(
				(category) => category.id === created.id
			)
		).toBe(false);
	});

	it('a second delete is not_found and writes nothing', async () => {
		const id = await person();
		const created = await newCategory(inConsole(id));
		await run('document_categories.delete', inConsole(id), { id: created.id });

		expect(
			await caught(run('document_categories.delete', inConsole(id), { id: created.id }))
		).toMatchObject({ code: 'not_found' });
		expect(await events('document_category.deleted', created.id)).toHaveLength(1);
	});

	it('an agent may run every category operation without confirmation', async () => {
		const { getOperation } = await modules();
		for (const name of ['list', 'create', 'update', 'reorder', 'delete']) {
			expect(getOperation(`document_categories.${name}`)?.agent).toBe('allowed');
		}
	});
});

// The console names things, it does not slug them (12 Dec 2026): a category
// is created from its name, and its events name it.
describe('a document category is named by its name', () => {
	const unique = () => `Verträge ${randomUUID().slice(0, 8)}`;
	const create = (actor: Actor, translations: Record<string, Record<string, string>>) =>
		run('document_categories.create', actor, { translations }) as Promise<AdminCategory>;

	it('a create with no slug makes the slug from the default-locale name', async () => {
		const id = await person();
		const name = unique();
		const created = await create(inConsole(id), {
			de: { name },
			en: { name: `Contracts ${name.slice(-8)}` }
		});
		categories.push(created.id);

		expect(created.slug).toBe(`vertrage-${name.slice(-8)}`);
		const [event] = await events('document_category.created', created.id);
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

		await run('document_categories.delete', inConsole(id), { id: created.id });
		const [event] = await events('document_category.deleted', created.id);
		expect(event?.meta).toEqual({ name });
	});
});
