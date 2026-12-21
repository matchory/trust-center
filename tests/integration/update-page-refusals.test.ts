import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * The update page's refusals as the page reads them. The console never bounded
 * an update's text, so a post may already hold more than `TRANSLATION_MAX`; the
 * form sends every locale, and a refusal that names no field the page shows
 * would leave the operator with nothing saved and nothing said.
 */
const LOCALES = ['de', 'en'];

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'update-page-refusals-'))
	});
});

const posts: string[] = [];
let staffId: string;

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const updates = await import('../../src/lib/server/content/updates');
	return { db: getDb(), schema, updates };
}

beforeAll(async () => {
	const { db } = await modules();
	staffId = await seedStaff(db);
});

afterAll(async () => {
	const { db, schema } = await modules();
	if (posts.length > 0)
		await db.delete(schema.updatePost).where(inArray(schema.updatePost.id, posts));
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

async function post(id: string, fields: Record<string, string>): Promise<unknown> {
	const { actions } = await import('../../src/routes/(admin)/admin/updates/[id=uuid]/+page.server');
	const body = new FormData();
	// As the editor's save bar posts a text-only save: each changed field named
	// in `_changed`, so only `updates.set_translations` runs.
	for (const [name, value] of Object.entries(fields)) {
		body.set(name, value);
		if (name !== 'expectedUpdatedAt') body.append('_changed', name);
	}
	const event = {
		...fakeRequestEvent({ params: { id }, locals: { staff: { id: staffId } } as never }),
		request: new Request('https://trust.example.com/', { method: 'POST', body })
	};
	try {
		return await (actions.save as (event: unknown) => Promise<unknown>)(event);
	} catch (cause) {
		return cause;
	}
}

it('a text past the bound is refused on its field, naming its locale, and writes nothing', async () => {
	const { db, schema, updates } = await modules();
	const id = await updates.createUpdate(db, {
		slug: `refusals-${randomUUID().slice(0, 8)}`,
		kind: 'advisory'
	});
	posts.push(id);
	const long = 'x'.repeat(25_000);
	await updates.setUpdateTranslation(db, id, 'de', { title: 'Alt', body: 'Text.' });
	await updates.setUpdateTranslation(db, id, 'en', { title: 'Old', body: long });
	const [row] = await db
		.select({ updatedAt: schema.updatePost.updatedAt })
		.from(schema.updatePost)
		.where(eq(schema.updatePost.id, id));

	expect(
		await post(id, {
			expectedUpdatedAt: row!.updatedAt.toISOString(),
			'title.de': 'Neu',
			'body.de': 'Text.',
			'title.en': 'Old',
			'body.en': long
		})
	).toMatchObject({ status: 400, data: { field: 'body', locale: 'en', message: 'too-long' } });
	const [german] = await db
		.select({ title: schema.updatePostTranslation.title })
		.from(schema.updatePostTranslation)
		.where(
			and(
				eq(schema.updatePostTranslation.postId, id),
				eq(schema.updatePostTranslation.locale, 'de')
			)
		);
	expect(german!.title).toBe('Alt');
});
