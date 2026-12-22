import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { SeededRows, seedStaff } from '../setup/fixtures';

/**
 * PORTAL-UNNAMED-CATEGORY: a category with no name is skipped by the portal's
 * document list while the request page still offers its documents. The console
 * refuses to save one without a name in the default locale.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'category-names-'))
	});
});

const seeded = new SeededRows();
let staffId: string;

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const documents = await import('../../src/lib/server/content/documents');
	return { db: getDb(), schema, documents };
}

beforeAll(async () => {
	staffId = await seedStaff((await modules()).db);
});

afterAll(async () => {
	const { db, schema } = await modules();
	await seeded.cleanUp(db);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

/** The list's create, or the category editor's save (`id` given). */
async function submit(action: 'create' | 'save', fields: Record<string, string>, id?: string) {
	const { actions } = id
		? await import('../../src/routes/(admin)/admin/documents/categories/[id=uuid]/+page.server')
		: await import('../../src/routes/(admin)/admin/documents/categories/+page.server');
	const form = new FormData();
	for (const [name, value] of Object.entries(fields)) form.set(name, value);
	const event = fakeRequestEvent({
		params: id ? { id } : {},
		locals: { staff: { id: staffId }, locale: 'de' } as never
	});
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	try {
		return await (actions as Record<string, (event: unknown) => Promise<unknown>>)[action]!({
			...event,
			request
		});
	} catch (thrown) {
		// A successful create lands on the list: SvelteKit's redirect is thrown.
		if (thrown && typeof thrown === 'object' && 'location' in thrown) return { redirected: true };
		throw thrown;
	}
}

async function categoryBySlug(slug: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.select({ id: schema.documentCategory.id })
		.from(schema.documentCategory)
		.where(eq(schema.documentCategory.slug, slug));
	return row;
}

it('refuses a new category with no name in the default locale, and creates nothing', async () => {
	const stamp = randomUUID().slice(0, 8);

	// A name in another locale is not enough: a German visitor would not see it.
	// The English name would make the address, so that is where a row would be.
	const result = await submit('create', { 'name.de': '  ', 'name.en': `Reports ${stamp}` });

	expect(result).toMatchObject({ status: 400, data: { field: 'name', locale: 'de' } });
	expect(await categoryBySlug(`reports-${stamp}`)).toBeUndefined();
});

it('creates a category named in the default locale', async () => {
	// The form asks for no slug: the address is made from the default-locale name.
	const stamp = randomUUID().slice(0, 8);

	expect(await submit('create', { 'name.de': `Berichte ${stamp}` })).toEqual({ redirected: true });

	const row = await categoryBySlug(`berichte-${stamp}`);
	expect(row).toBeDefined();
	seeded.categories.push(row!.id);
});

it('refuses a save in the editor that leaves the default-locale name empty', async () => {
	const { db, schema, documents } = await modules();
	const id = await documents.createCategory(db, { slug: `legacy-${randomUUID().slice(0, 8)}` });
	seeded.categories.push(id);

	// The shape a category saved before this refusal existed can have: no name
	// anywhere. Saving it again must give it one.
	const [category0] = await db
		.select({ updatedAt: schema.documentCategory.updatedAt })
		.from(schema.documentCategory)
		.where(eq(schema.documentCategory.id, id));
	const result = await submit(
		'save',
		{ expectedUpdatedAt: category0!.updatedAt.toISOString(), 'name.en': 'Reports' },
		id
	);

	expect(result).toMatchObject({ status: 400, data: { field: 'name', locale: 'de' } });
	const [category] = (await documents.listCategories(db)).filter((row) => row.id === id);
	expect(category?.names).toEqual({});
});
