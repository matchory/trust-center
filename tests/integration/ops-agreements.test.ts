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
 * the concurrency check every update carries and the agent modes. What
 * requesters are asked to sign waits for the person: publishing, retiring, and
 * the text of a published version.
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
	const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
	const templates = await import('../../src/lib/server/nda/templates');
	return { db: getDb(), schema, getOperation, runOperation, confirmPendingAction, templates };
}

const staff: string[] = [];
const templates: string[] = [];
const grants: string[] = [];
const clients: string[] = [];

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
	if (grants.length > 0) {
		await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	if (clients.length > 0) {
		await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
	}
	if (staff.length > 0)
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
});

// `seedStaff` makes an approver; agreements are an admin's.
async function person(role: 'admin' | 'approver' = 'admin'): Promise<string> {
	const { db, schema } = await modules();
	const id = await seedStaff(db);
	staff.push(id);
	await db.update(schema.staffUser).set({ role }).where(eq(schema.staffUser.id, id));
	return id;
}

async function agentOf(staffId: string) {
	const { db, schema } = await modules();
	const [client] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: `https://agent-${randomUUID()}.example/client.json`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning({ id: schema.oauthClient.id });
	clients.push(client!.id);
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: staffId,
			clientId: client!.id,
			clientHost: 'agent.example',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'admin'
		})
		.returning({ id: schema.oauthGrant.id });
	grants.push(grant!.id);
	return {
		kind: 'staff' as const,
		staffId,
		via: { kind: 'oauth' as const, grantId: grant!.id, clientHost: 'agent.example' }
	};
}

const inConsole = (staffId: string) => ({
	kind: 'staff' as const,
	staffId,
	via: { kind: 'console' as const }
});
type Actor = ReturnType<typeof inConsole> | Awaited<ReturnType<typeof agentOf>>;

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

async function pending(id: string) {
	const { db, schema } = await modules();
	const [row] = await db.select().from(schema.pendingAction).where(eq(schema.pendingAction.id, id));
	return row!;
}

type Version = {
	id: string;
	version: number;
	effectiveFrom: string | null;
	retiredAt: string | null;
	updatedAt: string;
	bodies: Record<string, { bodyMd: string }>;
};

/** A template with one draft version, read back as `agreements.get` shows it. */
async function newDraft(actor: Actor): Promise<{ template: AdminTemplate; version: Version }> {
	const template = await newTemplate(actor);
	const { versionId } = (await run('agreements.create_version', actor, {
		templateId: template.id
	})) as { versionId: string };
	return { template, version: await versionOf(template.id, versionId) };
}

async function versionOf(templateId: string, versionId: string): Promise<Version> {
	const got = (await run('agreements.get', inConsole(await person()), {
		id: templateId
	})) as { versions: Version[] };
	return got.versions.find((version) => version.id === versionId)!;
}

const BODIES = { en: '# Mutual NDA\n\nKeep it secret.', de: '# NDA\n\nGeheim halten.' };

/** A template whose one version is published in every enabled locale. */
async function newPublished(actor: Actor): Promise<{ template: AdminTemplate; version: Version }> {
	const { template, version } = await newDraft(inConsole(actor.staffId));
	const written = (await run('agreements.set_body', inConsole(actor.staffId), {
		versionId: version.id,
		expectedUpdatedAt: version.updatedAt,
		bodies: BODIES
	})) as Version;
	const published = (await run('agreements.publish_version', inConsole(actor.staffId), {
		versionId: version.id,
		expectedUpdatedAt: written.updatedAt
	})) as Version;
	return { template, version: published };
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
			// The name in the default locale (de), as it read after the write.
			meta: { name: 'NDA', locales: ['de', 'en'] }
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

	it('create_version copies the text of a version of the same agreement, and says so', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const { template, version } = await newPublished(inConsole(id));

		const copy = (await run('agreements.create_version', inConsole(id), {
			templateId: template.id,
			copyFrom: version.id
		})) as { versionId: string; version: number };
		expect(copy.version).toBe(2);
		const copied = await versionOf(template.id, copy.versionId);
		expect(copied.bodies).toEqual({ en: { bodyMd: BODIES.en }, de: { bodyMd: BODIES.de } });
		// A draft, whatever it starts with.
		expect(copied.effectiveFrom).toBeNull();
		const [event] = await events('nda_template_version.created', copy.versionId);
		expect(event).toMatchObject({ meta: { version: 2, copiedFrom: 1 } });

		// Another agreement's version is refused, and nothing is created.
		const other = await newPublished(inConsole(id));
		expect(
			await caught(
				run('agreements.create_version', inConsole(id), {
					templateId: template.id,
					copyFrom: other.version.id
				})
			)
		).toMatchObject({ code: 'invalid', field: 'copyFrom' });
		const versions = await db
			.select({ id: schema.ndaTemplateVersion.id })
			.from(schema.ndaTemplateVersion)
			.where(eq(schema.ndaTemplateVersion.templateId, template.id));
		expect(versions).toHaveLength(2);
	});

	it('the console names the version in force that effectiveVersion serves, publish order deciding', async () => {
		const { db, templates: nda } = await modules();
		const id = await person();
		const { template } = await newDraft(inConsole(id));
		// Versions 2 and 3, complete; 3 published first, then 2: the newest
		// publication is in force, whatever its number.
		const draft = async () => {
			const { versionId } = (await run('agreements.create_version', inConsole(id), {
				templateId: template.id
			})) as { versionId: string };
			const version = await versionOf(template.id, versionId);
			return (await run('agreements.set_body', inConsole(id), {
				versionId,
				expectedUpdatedAt: version.updatedAt,
				bodies: BODIES
			})) as Version;
		};
		const two = await draft();
		const three = await draft();
		const publish = (version: Version) =>
			run('agreements.publish_version', inConsole(id), {
				versionId: version.id,
				expectedUpdatedAt: version.updatedAt
			});
		await publish(three);
		await publish(two);

		const served = await nda.effectiveVersion(db, template.id, ['de', 'en']);
		const listed = await nda.getTemplate(db, template.id, ['de', 'en']);
		expect(served?.version).toBe(2);
		expect(listed?.effectiveVersionNumber).toBe(served?.version);
	});

	it.each([
		['the console', async (id: string) => inConsole(id)],
		['an agent', agentOf]
	])('set_body from %s refuses a stored text sent empty, and writes nothing', async (_who, as) => {
		const id = await person();
		const actor = await as(id);
		const { template, version } = await newDraft(inConsole(id));
		const written = (await run('agreements.set_body', inConsole(id), {
			versionId: version.id,
			expectedUpdatedAt: version.updatedAt,
			bodies: { en: '# NDA' }
		})) as Version;

		expect(
			await caught(
				run('agreements.set_body', actor, {
					versionId: version.id,
					expectedUpdatedAt: written.updatedAt,
					bodies: { de: '# Neu', en: ' ' }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'body', locale: 'en', reason: 'not_removable' });
		// With the version from before the text was written, it is stale first.
		expect(
			await caught(
				run('agreements.set_body', actor, {
					versionId: version.id,
					expectedUpdatedAt: version.updatedAt,
					bodies: { en: ' ' }
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt', reason: 'stale' });
		const kept = await versionOf(template.id, version.id);
		expect(kept.bodies).toEqual({ en: { bodyMd: '# NDA' } });
		expect(kept.updatedAt).toBe(written.updatedAt);

		// Left out, the stored text stays and the other language is written.
		const added = (await run('agreements.set_body', actor, {
			versionId: version.id,
			expectedUpdatedAt: written.updatedAt,
			bodies: { de: '# Neu' }
		})) as Version;
		expect(added.bodies).toEqual({ de: { bodyMd: '# Neu' }, en: { bodyMd: '# NDA' } });
	});

	it('set_body with languages never filled and still empty changes and records nothing', async () => {
		const id = await person();
		const { version } = await newDraft(inConsole(id));

		const result = (await run('agreements.set_body', inConsole(id), {
			versionId: version.id,
			expectedUpdatedAt: version.updatedAt,
			bodies: { de: '', en: '  ' }
		})) as Version;
		expect(result.updatedAt).toBe(version.updatedAt);
		expect(await events('nda_template_version.updated', version.id)).toEqual([]);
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
	it('set_body on a draft version through an agent is allowed and writes one event with the locales', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const { version } = await newDraft(inConsole(id));

		const written = (await run('agreements.set_body', agent, {
			versionId: version.id,
			expectedUpdatedAt: version.updatedAt,
			// An empty locale is skipped, as the console skips an empty textarea.
			bodies: { en: `  ${BODIES.en}  `, de: ' ' }
		})) as Version;
		expect(written.bodies).toEqual({ en: { bodyMd: BODIES.en } });
		expect(written.updatedAt).not.toBe(version.updatedAt);

		const recorded = await events('nda_template_version.updated', version.id);
		expect(recorded).toHaveLength(1);
		expect(recorded[0]).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			subjectType: 'nda_template_version',
			meta: { locales: ['en'] }
		});

		// The text a caller last read is the one it overwrites.
		expect(
			await caught(
				run('agreements.set_body', agent, {
					versionId: version.id,
					expectedUpdatedAt: version.updatedAt,
					bodies: { en: BODIES.en }
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(
			await caught(
				run('agreements.set_body', agent, {
					versionId: version.id,
					expectedUpdatedAt: written.updatedAt,
					bodies: { fr: BODIES.en }
				})
			)
		).toMatchObject({ code: 'invalid', locale: 'fr' });
	});

	it('set_body on a published version through an agent needs confirmation', async () => {
		const { db, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { template, version } = await newPublished(inConsole(id));
		const changed = '# Mutual NDA\n\nKeep it very secret.';

		const refusal = (await caught(
			run('agreements.set_body', agent, {
				versionId: version.id,
				expectedUpdatedAt: version.updatedAt,
				bodies: { en: changed }
			})
		)) as { code: string; pendingActionId: string };
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const asked = await pending(refusal.pendingActionId);
		expect(asked.description).toBe(
			`Change the text of version 1 of the agreement ${template.slug}, which requesters are, or may again be, asked to sign`
		);
		expect(asked.input).toMatchObject({ expectedUpdatedAt: version.updatedAt });
		expect((await versionOf(template.id, version.id)).bodies.en).toEqual({ bodyMd: BODIES.en });

		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toEqual({ outcome: 'confirmed' });
		expect((await versionOf(template.id, version.id)).bodies.en).toEqual({ bodyMd: changed });
		const recorded = await events('nda_template_version.updated', version.id);
		expect(recorded.at(-1)).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { locales: ['en'], confirmedVia: 'console' }
		});
	});

	it('a stale set_body on a published version is a conflict, not a request', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { template, version } = await newPublished(inConsole(id));
		// A person's edit lands after the agent read the version.
		const edited = (await run('agreements.set_body', inConsole(id), {
			versionId: version.id,
			expectedUpdatedAt: version.updatedAt,
			bodies: { en: '# Mutual NDA\n\nThe person’s text.' }
		})) as Version;

		// Queued, the stale request would carry the server's newer version and,
		// confirmed, overwrite the person's edit with text written before it.
		for (const stale of [version.updatedAt, '2999-01-01T00:00:00.000Z']) {
			expect(
				await caught(
					run('agreements.set_body', agent, {
						versionId: version.id,
						expectedUpdatedAt: stale,
						bodies: { en: '# Mutual NDA\n\nThe agent’s text.' }
					})
				)
			).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		}
		expect(
			await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.grantId, agent.via.grantId))
		).toEqual([]);
		expect((await versionOf(template.id, version.id)).bodies.en).toEqual(edited.bodies.en);
	});

	it('a body outside the subset on a published version is invalid before anything is queued', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { version } = await newPublished(inConsole(id));

		expect(
			await caught(
				run('agreements.set_body', agent, {
					versionId: version.id,
					expectedUpdatedAt: version.updatedAt,
					bodies: { de: BODIES.de, en: '# NDA\n\n<script>alert(1)</script>' }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'body', locale: 'en', detail: 'html' });
		expect(
			await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.grantId, agent.via.grantId))
		).toEqual([]);
	});

	it('an emptied text of a published version is refused at once, never put to the person', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { template, version } = await newPublished(inConsole(id));

		expect(
			await caught(
				run('agreements.set_body', agent, {
					versionId: version.id,
					expectedUpdatedAt: version.updatedAt,
					bodies: { de: '# Neu', en: ' ' }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'body', locale: 'en', reason: 'not_removable' });
		expect(
			await db.$count(schema.pendingAction, eq(schema.pendingAction.grantId, agent.via.grantId))
		).toBe(0);

		// Out of date as well, it is that first: the caller has to read again.
		const stale = new Date(Date.parse(version.updatedAt) - 60_000).toISOString();
		expect(
			await caught(
				run('agreements.set_body', agent, {
					versionId: version.id,
					expectedUpdatedAt: stale,
					bodies: { en: ' ' }
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt', reason: 'stale' });

		// A call that names no language changes none, and waits for nobody.
		const result = (await run('agreements.set_body', agent, {
			versionId: version.id,
			expectedUpdatedAt: version.updatedAt,
			bodies: {}
		})) as Version;
		expect(result.bodies).toEqual((await versionOf(template.id, version.id)).bodies);
		expect(result.bodies.en).toEqual({ bodyMd: BODIES.en });
		expect(result.updatedAt).toBe(version.updatedAt);
		// Only the setup's own write.
		expect(await events('nda_template_version.updated', version.id)).toHaveLength(1);
	});

	it('a pending set_body confirmed after the version was accepted is refused', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { template, version } = await newPublished(inConsole(id));

		const refusal = (await caught(
			run('agreements.set_body', agent, {
				versionId: version.id,
				expectedUpdatedAt: version.updatedAt,
				bodies: { en: '# Changed\n\nAfter the fact.' }
			})
		)) as { code: string; pendingActionId: string };
		expect(refusal).toMatchObject({ code: 'confirmation_required' });

		// What `recordAcceptance` writes on a version's first acceptance. It does
		// not move `updated_at`, so the pinned version still matches: the refusal
		// is the immutability of what somebody signed, not a stale read.
		await db
			.update(schema.ndaTemplateVersion)
			.set({ firstAcceptedAt: new Date() })
			.where(eq(schema.ndaTemplateVersion.id, version.id));
		const before = await events('nda_template_version.updated', version.id);

		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toMatchObject({
			outcome: 'failed',
			error: { code: 'precondition', field: 'body', detail: 'immutable' }
		});
		expect((await versionOf(template.id, version.id)).bodies).toEqual({
			en: { bodyMd: BODIES.en },
			de: { bodyMd: BODIES.de }
		});
		expect(await events('nda_template_version.updated', version.id)).toHaveLength(before.length);

		// Asked again, it is refused at once: nothing a person could confirm.
		expect(
			await caught(
				run('agreements.set_body', agent, {
					versionId: version.id,
					expectedUpdatedAt: version.updatedAt,
					bodies: { en: '# Changed\n\nAfter the fact.' }
				})
			)
		).toMatchObject({ code: 'precondition', field: 'body', detail: 'immutable' });
	});

	it('a body outside the subset writes no locale', async () => {
		const id = await person();
		const { template, version } = await newDraft(inConsole(id));

		expect(
			await caught(
				run('agreements.set_body', inConsole(id), {
					versionId: version.id,
					expectedUpdatedAt: version.updatedAt,
					// `de` first in the enabled order, and valid; `en` is not.
					bodies: { de: BODIES.de, en: '# NDA\n\n<script>alert(1)</script>' }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'body', locale: 'en', detail: 'html' });
		expect((await versionOf(template.id, version.id)).bodies).toEqual({});
		expect(await events('nda_template_version.updated', version.id)).toHaveLength(0);
	});

	it('publish through an agent needs confirmation; confirmed, it writes nda_template_version.published', async () => {
		const { db, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { template, version } = await newDraft(inConsole(id));
		const written = (await run('agreements.set_body', agent, {
			versionId: version.id,
			expectedUpdatedAt: version.updatedAt,
			bodies: BODIES
		})) as Version;

		const refusal = (await caught(
			run('agreements.publish_version', agent, { versionId: version.id })
		)) as { code: string; pendingActionId: string };
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const asked = await pending(refusal.pendingActionId);
		expect(asked.description).toBe(
			`Publish version 1 of the agreement ${template.slug}: requesters are asked to sign it from now on`
		);
		expect(asked.input).toMatchObject({ expectedUpdatedAt: written.updatedAt });
		expect((await versionOf(template.id, version.id)).effectiveFrom).toBeNull();

		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toEqual({ outcome: 'confirmed' });
		expect((await versionOf(template.id, version.id)).effectiveFrom).toEqual(expect.any(String));
		const [published] = await events('nda_template_version.published', version.id);
		expect(published).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			subjectType: 'nda_template_version',
			meta: { confirmedVia: 'console' }
		});

		// From the console, the event's meta stays the console's `{}`.
		const other = await newPublished(inConsole(id));
		const [fromConsole] = await events('nda_template_version.published', other.version.id);
		expect(fromConsole).toMatchObject({ actorId: id, actorGrantId: null, meta: {} });
	});

	it("publishing without every locale's body is a precondition at once and records nothing", async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { template, version } = await newDraft(inConsole(id));
		await run('agreements.set_body', inConsole(id), {
			versionId: version.id,
			expectedUpdatedAt: version.updatedAt,
			bodies: { en: BODIES.en }
		});

		// Refused for the agent as for the console, not put to a person who
		// could only confirm a refusal.
		for (const actor of [inConsole(id), agent]) {
			expect(
				await caught(run('agreements.publish_version', actor, { versionId: version.id }))
			).toMatchObject({ code: 'precondition', field: 'publish', detail: 'incomplete' });
		}
		expect(
			await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.grantId, agent.via.grantId))
		).toEqual([]);

		expect((await versionOf(template.id, version.id)).effectiveFrom).toBeNull();
		expect(await events('nda_template_version.published', version.id)).toHaveLength(0);
	});

	it('a pending publish confirmed after the draft text changed fails as stale', async () => {
		const { db, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { template, version } = await newDraft(inConsole(id));
		const written = (await run('agreements.set_body', inConsole(id), {
			versionId: version.id,
			expectedUpdatedAt: version.updatedAt,
			bodies: BODIES
		})) as Version;

		const refusal = (await caught(
			run('agreements.publish_version', agent, { versionId: version.id })
		)) as { code: string; pendingActionId: string };
		expect(refusal).toMatchObject({ code: 'confirmation_required' });

		// The person confirms a publish of the text they read, not of this one.
		const changed = '# Mutual NDA\n\nKeep it secret, mostly.';
		await run('agreements.set_body', inConsole(id), {
			versionId: version.id,
			expectedUpdatedAt: written.updatedAt,
			bodies: { en: changed }
		});

		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toMatchObject({ outcome: 'failed', error: { code: 'conflict', field: 'expectedUpdatedAt' } });
		const after = await versionOf(template.id, version.id);
		expect(after.effectiveFrom).toBeNull();
		expect(after.bodies.en).toEqual({ bodyMd: changed });
		expect(await events('nda_template_version.published', version.id)).toHaveLength(0);
	});

	it('publishing a published version is a precondition', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const { template, version } = await newPublished(inConsole(id));

		for (const actor of [inConsole(id), agent]) {
			expect(
				await caught(run('agreements.publish_version', actor, { versionId: version.id }))
			).toMatchObject({ code: 'precondition', field: 'publish', detail: 'already-published' });
		}
		expect((await versionOf(template.id, version.id)).effectiveFrom).toBe(version.effectiveFrom);
		expect(await events('nda_template_version.published', version.id)).toHaveLength(1);
	});

	it('retire through an agent needs confirmation; retiring a retired version writes nothing', async () => {
		const { db, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { template, version } = await newPublished(inConsole(id));

		const refusal = (await caught(
			run('agreements.retire_version', agent, { versionId: version.id })
		)) as { code: string; pendingActionId: string };
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const asked = await pending(refusal.pendingActionId);
		expect(asked.description).toBe(
			`Retire version 1 of the agreement ${template.slug}: requesters are no longer asked to sign it`
		);
		expect(asked.input).toMatchObject({ expectedUpdatedAt: version.updatedAt });
		expect((await versionOf(template.id, version.id)).retiredAt).toBeNull();

		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toEqual({ outcome: 'confirmed' });
		const retired = await versionOf(template.id, version.id);
		expect(retired.retiredAt).toEqual(expect.any(String));
		const [event] = await events('nda_template_version.retired', version.id);
		expect(event).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { version: 1, confirmedVia: 'console' }
		});

		// A double submit, or a form from a stale tab: the version is returned
		// as it is and the append-only log gains nothing.
		for (const actor of [inConsole(id), agent]) {
			expect(
				await run('agreements.retire_version', actor, { versionId: version.id })
			).toMatchObject({ id: version.id, retiredAt: retired.retiredAt });
		}
		expect(await events('nda_template_version.retired', version.id)).toHaveLength(1);

		// A draft was never in force, so there is nothing to retire.
		const draft = await newDraft(inConsole(id));
		expect(
			await caught(run('agreements.retire_version', inConsole(id), { versionId: draft.version.id }))
		).toMatchObject({ code: 'precondition', field: 'retire', detail: 'not-published' });
	});
});

describe('an approver and agreements', () => {
	it.each([
		['agreements.list', () => ({})],
		['agreements.get', () => ({ id: randomUUID() })],
		['agreements.create', () => ({ slug: `ops-nda-${randomUUID().slice(0, 8)}` })],
		[
			'agreements.update',
			() => ({ id: randomUUID(), expectedUpdatedAt: new Date().toISOString() })
		],
		['agreements.set_translations', () => ({ id: randomUUID(), translations: {} })],
		['agreements.create_version', () => ({ templateId: randomUUID() })],
		['agreements.set_body', () => ({ versionId: randomUUID(), bodies: {} })],
		['agreements.publish_version', () => ({ versionId: randomUUID() })],
		['agreements.retire_version', () => ({ versionId: randomUUID() })]
	])('%s is forbidden to an approver', async (name, input) => {
		const id = await person('approver');
		for (const actor of [inConsole(id), await agentOf(id)]) {
			expect(await caught(run(name, actor, input()))).toMatchObject({ code: 'forbidden' });
		}
	});
});

// The console names things, it does not slug them (12 Dec 2026): an agreement
// is created from its name, and every sentence about it quotes the name.
describe('an agreement is named by its name', () => {
	const title = () => `Mutual NDA ${randomUUID().slice(0, 8)}`;

	it('a create with a name and no slug makes the slug from the default-locale name', async () => {
		const id = await person();
		const name = title();
		const created = (await run('agreements.create', inConsole(id), {
			translations: {
				de: { name, description: 'Beidseitig.' },
				en: { name: `${name} (en)` }
			}
		})) as AdminTemplate;
		templates.push(created.id);

		expect(created.slug).toBe(name.toLowerCase().replace(/ /g, '-'));
		expect(created.names).toEqual({ de: name, en: `${name} (en)` });
		expect(created.descriptions).toEqual({ de: 'Beidseitig.' });
		const [event] = await events('nda_template.created', created.id);
		expect(event?.meta).toEqual({ slug: created.slug, name });
	});

	it('a second agreement with the same name gets the next free slug', async () => {
		const id = await person();
		const name = title();
		const first = (await run('agreements.create', inConsole(id), {
			translations: { de: { name } }
		})) as AdminTemplate;
		const second = (await run('agreements.create', inConsole(id), {
			translations: { de: { name } }
		})) as AdminTemplate;
		templates.push(first.id, second.id);

		expect(second.slug).toBe(`${first.slug}-2`);
	});

	it('a create with neither a slug nor a name is invalid on slug', async () => {
		const id = await person();
		expect(await caught(run('agreements.create', inConsole(id), {}))).toMatchObject({
			code: 'invalid',
			field: 'slug'
		});
	});

	it('a create with a description and no name is invalid on name', async () => {
		const id = await person();
		expect(
			await caught(
				run('agreements.create', inConsole(id), {
					slug: `ops-nda-${randomUUID().slice(0, 8)}`,
					translations: { en: { description: 'Mutual.' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'name', locale: 'en' });
	});

	it('the sentence a person confirms quotes the name, not the slug', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const name = title();
		const created = (await run('agreements.create', inConsole(id), {
			translations: { de: { name: `${name} (de)` }, en: { name } }
		})) as AdminTemplate;
		templates.push(created.id);
		const { versionId } = (await run('agreements.create_version', inConsole(id), {
			templateId: created.id
		})) as { versionId: string };
		const version = await versionOf(created.id, versionId);
		await run('agreements.set_body', inConsole(id), {
			versionId,
			expectedUpdatedAt: version.updatedAt,
			bodies: BODIES
		});

		const refusal = (await caught(run('agreements.publish_version', agent, { versionId }))) as {
			pendingActionId: string;
		};
		// The caller's locale is `en` (see `run`).
		expect((await pending(refusal.pendingActionId)).description).toBe(
			`Publish version 1 of the agreement “${name}”: requesters are asked to sign it from now on`
		);
	});

	it('the update event names the agreement as it reads', async () => {
		const id = await person();
		const name = title();
		const created = (await run('agreements.create', inConsole(id), {
			translations: { de: { name } }
		})) as AdminTemplate;
		templates.push(created.id);
		const slug = `ops-nda-${randomUUID().slice(0, 8)}`;

		await run('agreements.update', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			slug
		});
		const [event] = await events('nda_template.updated', created.id);
		expect(event?.meta).toEqual({ slug, name });
	});
});
