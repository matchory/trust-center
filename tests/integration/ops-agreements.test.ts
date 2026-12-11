import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The agreement operations (operations phase 2 spec): the agreement editor's
 * actions, one to one, so their audit events are the console's events, plus
 * the concurrency check every update carries.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-agreements-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const templates = await import('../../src/lib/server/nda/templates');
	return { db: getDb(), schema, getOperation, runOperation, templates };
}

const staff: string[] = [];
const templates: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	// Versions first: they reference their template under RESTRICT. Bodies
	// cascade from their version, translations from their template.
	if (templates.length > 0) {
		await db
			.delete(schema.ndaTemplateVersion)
			.where(inArray(schema.ndaTemplateVersion.templateId, templates));
		await db.delete(schema.ndaTemplate).where(inArray(schema.ndaTemplate.id, templates));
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

const inConsole = (staffId: string) => ({ staffId, via: { kind: 'console' as const } });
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

type AdminTemplate = {
	id: string;
	slug: string;
	updatedAt: string;
	names: Record<string, string>;
	descriptions: Record<string, string>;
	versions: {
		id: string;
		version: number;
		updatedAt: string;
		locales: string[];
		bodies: Record<string, { bodyMd: string }>;
	}[];
};

async function newTemplate(actor: Actor): Promise<AdminTemplate> {
	const created = (await run('agreements.create', actor, {
		slug: `ops-nda-${randomUUID().slice(0, 8)}`
	})) as AdminTemplate;
	templates.push(created.id);
	return created;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

describe('agreement operations', () => {
	it('create writes nda_template.created with the slug', async () => {
		const id = await person();
		const created = await newTemplate(inConsole(id));

		expect(created).toMatchObject({ names: {}, descriptions: {}, versions: [] });
		expect(created.updatedAt).toEqual(expect.any(String));
		const [event] = await events('nda_template.created', created.id);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'nda_template',
			meta: { slug: created.slug }
		});

		const listed = (await run('agreements.list', inConsole(id), {})) as AdminTemplate[];
		expect(listed.find((row) => row.id === created.id)).toMatchObject({
			slug: created.slug,
			updatedAt: created.updatedAt
		});
	});

	it('update writes nda_template.updated', async () => {
		const id = await person();
		const created = await newTemplate(inConsole(id));
		const slug = `ops-nda-${randomUUID().slice(0, 8)}`;

		const updated = (await run('agreements.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			slug
		})) as AdminTemplate;
		expect(updated.slug).toBe(slug);
		const [event] = await events('nda_template.updated', created.id);
		expect(event).toMatchObject({ actorId: id, subjectType: 'nda_template', meta: { slug } });
	});

	it('stale expectedUpdatedAt is a conflict', async () => {
		const id = await person();
		const created = await newTemplate(inConsole(id));
		await run('agreements.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			slug: `ops-nda-${randomUUID().slice(0, 8)}`
		});

		expect(
			await caught(
				run('agreements.update', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					slug: `ops-nda-${randomUUID().slice(0, 8)}`
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(
			await caught(
				run('agreements.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { en: { name: 'NDA' } }
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('nda_template.updated', created.id)).toHaveLength(1);
		expect(await events('nda_template.translation.updated', created.id)).toHaveLength(0);
	});

	it('taken slug is a conflict on slug', async () => {
		const id = await person();
		const first = await newTemplate(inConsole(id));
		const second = await newTemplate(inConsole(id));

		expect(
			await caught(
				run('agreements.update', inConsole(id), {
					id: second.id,
					expectedUpdatedAt: second.updatedAt,
					slug: first.slug
				})
			)
		).toMatchObject({ code: 'conflict', field: 'slug' });
		expect(
			await caught(run('agreements.create', inConsole(id), { slug: first.slug }))
		).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	it('set_translations requires a name per filled locale', async () => {
		const id = await person();
		const created = await newTemplate(inConsole(id));

		expect(
			await caught(
				run('agreements.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { en: { name: ' ', description: 'Mutual.' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'name', locale: 'en' });

		const result = (await run('agreements.set_translations', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: { en: { name: 'Mutual NDA' }, de: { name: 'NDA', description: 'Beidseitig.' } }
		})) as AdminTemplate;
		expect(result.names).toEqual({ en: 'Mutual NDA', de: 'NDA' });
		expect(result.descriptions).toEqual({ de: 'Beidseitig.' });
		expect(result.updatedAt).not.toBe(created.updatedAt);
		const [event] = await events('nda_template.translation.updated', created.id);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'nda_template',
			meta: { locales: ['de', 'en'] }
		});
	});

	it('create_version numbers versions in order and writes nda_template_version.created', async () => {
		const id = await person();
		const created = await newTemplate(inConsole(id));

		const first = (await run('agreements.create_version', inConsole(id), {
			templateId: created.id
		})) as { versionId: string; version: number };
		const second = (await run('agreements.create_version', inConsole(id), {
			templateId: created.id
		})) as { versionId: string; version: number };
		expect([first.version, second.version]).toEqual([1, 2]);

		for (const { versionId, version } of [first, second]) {
			const [event] = await events('nda_template_version.created', versionId);
			expect(event).toMatchObject({
				actorId: id,
				subjectType: 'nda_template_version',
				meta: { version }
			});
		}

		expect(
			await caught(run('agreements.create_version', inConsole(id), { templateId: randomUUID() }))
		).toMatchObject({ code: 'not_found' });
	});

	it("get returns each version's bodies", async () => {
		const { db, templates: nda } = await modules();
		const id = await person();
		const created = await newTemplate(inConsole(id));
		const { versionId } = (await run('agreements.create_version', inConsole(id), {
			templateId: created.id
		})) as { versionId: string };
		await nda.setVersionBody(db, versionId, 'en', '# Mutual NDA\n\nKeep it secret.');
		await nda.setVersionBody(db, versionId, 'de', '# NDA\n\nGeheim halten.');
		await run('agreements.create_version', inConsole(id), { templateId: created.id });

		const got = (await run('agreements.get', inConsole(id), { id: created.id })) as AdminTemplate;
		expect(got.versions.map((version) => version.version)).toEqual([2, 1]);
		expect(got.versions[0]!.bodies).toEqual({});
		expect(got.versions[1]).toMatchObject({
			id: versionId,
			locales: ['de', 'en'],
			bodies: {
				en: { bodyMd: '# Mutual NDA\n\nKeep it secret.' },
				de: { bodyMd: '# NDA\n\nGeheim halten.' }
			}
		});
		expect(got.versions[1]!.updatedAt).toEqual(expect.any(String));

		expect(await caught(run('agreements.get', inConsole(id), { id: randomUUID() }))).toMatchObject({
			code: 'not_found'
		});
	});
});
