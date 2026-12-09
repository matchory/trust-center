import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Groups, categories and certifications carry the version an update is checked
 * against (operations spec §Operations, concurrency), and a certification need
 * not name an issuer.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'content-versioning-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const controls = await import('../../src/lib/server/content/controls');
	const documents = await import('../../src/lib/server/content/documents');
	const certifications = await import('../../src/lib/server/content/certifications');
	return { db: getDb(), schema, controls, documents, certifications };
}

const groups: string[] = [];
const categories: string[] = [];
const certificationIds: string[] = [];
const tag = Math.random().toString(36).slice(2, 8);

afterAll(async () => {
	const { db, schema } = await modules();
	if (certificationIds.length)
		await db.delete(schema.certification).where(inArray(schema.certification.id, certificationIds));
	if (groups.length)
		await db.delete(schema.controlGroup).where(inArray(schema.controlGroup.id, groups));
	if (categories.length)
		await db.delete(schema.documentCategory).where(inArray(schema.documentCategory.id, categories));
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

describe('content versioning', () => {
	it('updateControlGroup stamps updated_at', async () => {
		const { db, schema, controls } = await modules();
		const id = await controls.createControlGroup(db, { slug: `cv-group-${tag}` });
		groups.push(id);
		const read = async () =>
			(await controls.listControlGroups(db)).find((row) => row.id === id)!.updatedAt;
		const before = await read();
		expect(before).toBeInstanceOf(Date);
		await tick();
		await controls.updateControlGroup(db, id, { position: 3 });
		const after = await read();
		expect(after.getTime()).toBeGreaterThan(before.getTime());
		await tick();
		await controls.setControlGroupTranslation(db, id, 'de', { name: 'Gruppe', description: null });
		expect((await read()).getTime()).toBeGreaterThan(after.getTime());
		void schema;
	});

	it('updateCategory({}) stamps updated_at', async () => {
		const { db, documents } = await modules();
		const id = await documents.createCategory(db, { slug: `cv-category-${tag}` });
		categories.push(id);
		const read = async () =>
			(await documents.listCategories(db)).find((row) => row.id === id)!.updatedAt;
		const before = await read();
		await tick();
		await documents.updateCategory(db, id, {});
		const after = await read();
		expect(after.getTime()).toBeGreaterThan(before.getTime());
		await tick();
		await documents.setCategoryTranslation(db, id, 'de', { name: 'Kategorie' });
		expect((await read()).getTime()).toBeGreaterThan(after.getTime());
	});

	it('listCategories returns updatedAt', async () => {
		const { db, documents } = await modules();
		const id = await documents.createCategory(db, { slug: `cv-list-${tag}` });
		categories.push(id);
		const row = (await documents.listCategories(db)).find((candidate) => candidate.id === id);
		expect(row?.updatedAt).toBeInstanceOf(Date);
	});

	it('a certification can be created without an issuer', async () => {
		const { db, schema, certifications } = await modules();
		const id = await certifications.createCertification(db, {
			slug: `cv-cert-${tag}`,
			framework: 'ISO 27001',
			issuer: null,
			validFrom: null,
			validUntil: null,
			certificateDocumentId: null
		});
		certificationIds.push(id);
		const [row] = await db
			.select()
			.from(schema.certification)
			.where(eq(schema.certification.id, id));
		expect(row?.issuer).toBeNull();
	});
});
