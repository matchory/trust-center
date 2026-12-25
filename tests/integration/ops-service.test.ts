import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Scope } from '../../src/lib/scopes';
import { namedControlGroup } from '../helpers/controls';
import { insertAnswerCategory } from '../helpers/answers';
import { seedStaff } from '../setup/fixtures';
import { caught } from '../helpers/ops';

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-service-'))
	});
	const { db } = await modules();
	staffId = await seedStaff(db);
	groupId = await namedControlGroup(db, `ops-service-${randomUUID().slice(0, 8)}`);
	answerCategoryId = await insertAnswerCategory(db, 'ops-service');
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { defineOperation } = await import('../../src/lib/server/ops/define');
	const store = await import('../../src/lib/server/service-principals/store');
	return {
		db: getDb(),
		schema,
		getOperation,
		runOperation,
		defineOperation,
		store
	};
}

let staffId: string;
let groupId: string;
let answerCategoryId: string;
const principals: string[] = [];
const controls: string[] = [];
const answers: string[] = [];
const posts: string[] = [];
const documents: string[] = [];
const docCategories: string[] = [];
const grants: string[] = [];
const clients: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	// What names a principal goes first: nothing cascades from it.
	if (documents.length > 0) {
		await db.delete(schema.document).where(inArray(schema.document.id, documents));
	}
	if (docCategories.length > 0) {
		await db
			.delete(schema.documentCategory)
			.where(inArray(schema.documentCategory.id, docCategories));
	}
	if (posts.length > 0)
		await db.delete(schema.updatePost).where(inArray(schema.updatePost.id, posts));
	if (answers.length > 0) await db.delete(schema.answer).where(inArray(schema.answer.id, answers));
	await db.delete(schema.answerCategory).where(eq(schema.answerCategory.id, answerCategoryId));
	if (controls.length > 0) {
		await db.delete(schema.control).where(inArray(schema.control.id, controls));
	}
	await db.delete(schema.controlGroup).where(eq(schema.controlGroup.id, groupId));
	if (grants.length > 0) {
		await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	if (clients.length > 0) {
		await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
	}
	if (principals.length > 0) {
		await db
			.delete(schema.servicePrincipalCredential)
			.where(inArray(schema.servicePrincipalCredential.principalId, principals));
		await db.delete(schema.servicePrincipal).where(inArray(schema.servicePrincipal.id, principals));
	}
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

const ALL: Scope[] = ['content:read', 'content:write', 'content:publish'];

async function service(scopes: Scope[], tokenScopes: Scope[] = scopes) {
	const { db, store } = await modules();
	const { id } = await store.createPrincipal(db, {
		name: 'CRM sync',
		description: '',
		scopes,
		labelIds: [],
		byStaffId: staffId
	});
	principals.push(id);
	const credential = await store.addSecretCredential(db, {
		principalId: id,
		expiresAt: null,
		byStaffId: staffId
	});
	if (typeof credential !== 'object' || credential === null) throw new Error('no credential');
	return {
		kind: 'service' as const,
		principalId: id,
		credentialId: credential.credentialId,
		tokenScopes
	};
}

type ServiceActor = Awaited<ReturnType<typeof service>>;
const inConsole = () => ({
	kind: 'staff' as const,
	staffId,
	via: { kind: 'console' as const }
});

async function agent() {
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

type Actor = ServiceActor | ReturnType<typeof inConsole> | Awaited<ReturnType<typeof agent>>;

async function run(name: string, actor: Actor, input: unknown) {
	const { getOperation, runOperation } = await modules();
	const op = getOperation(name);
	if (!op) throw new Error(`no operation ${name}`);
	return runOperation(op, actor, input, { locale: 'en' });
}

async function refusedOutright(promise: Promise<unknown>) {
	const error = (await caught(promise)) as { code: string; scope?: string };
	expect(error.code).toBe('forbidden');
	expect(error.scope).toBeUndefined();
}

type AdminControl = { id: string; slug: string; updatedAt: string; published: boolean };

async function newControl(actor: Actor): Promise<AdminControl> {
	const created = (await run('controls.create', actor, {
		slug: `ops-service-${randomUUID().slice(0, 8)}`,
		groupId,
		status: 'implemented',
		translations: { de: { title: 'Verschlüsselung' } }
	})) as AdminControl;
	controls.push(created.id);
	return created;
}

function updateInput(current: AdminControl, overrides: Record<string, unknown> = {}) {
	return {
		id: current.id,
		expectedUpdatedAt: current.updatedAt,
		slug: current.slug,
		groupId,
		status: 'implemented',
		published: current.published,
		evidence: [],
		ownerStaffId: null,
		reviewIntervalDays: null,
		...overrides
	};
}

async function controlRow(id: string) {
	const { db, schema } = await modules();
	const [row] = await db.select().from(schema.control).where(eq(schema.control.id, id));
	return row!;
}

async function pendingFor(id: string) {
	const { db, schema } = await modules();
	return db
		.select({ id: schema.pendingAction.id })
		.from(schema.pendingAction)
		.where(sql`${schema.pendingAction.input}->>'id' = ${id}`);
}

type Shape = { id: string; updatedAt: string };

async function newAnswer(): Promise<Shape> {
	const created = (await run('answers.create', inConsole(), {
		slug: `ops-service-${randomUUID().slice(0, 8)}`,
		categoryId: answerCategoryId,
		translations: { en: { question: 'Do you encrypt?', answer: 'Yes, at rest.' } }
	})) as Shape;
	answers.push(created.id);
	return created;
}

async function variantsOf(answerId: string) {
	const { db, schema } = await modules();
	return db.select().from(schema.answerVariant).where(eq(schema.answerVariant.answerId, answerId));
}

describe('a service principal in the runner', () => {
	it('runs within its scope and is recorded as itself, with its credential', async () => {
		const actor = await service(['content:write']);
		const created = await newControl(actor);

		const { db, schema } = await modules();
		const [event] = await db
			.select()
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'control.created'),
					eq(schema.auditEvent.subjectId, created.id)
				)
			);
		expect(event).toMatchObject({
			actorType: 'service',
			actorId: actor.principalId,
			actorCredentialId: actor.credentialId,
			actorGrantId: null
		});
	});

	it('is refused, naming the scope, for what it lacks', async () => {
		const actor = await service(['content:write']);
		expect(await caught(run('controls.list', actor, {}))).toMatchObject({
			code: 'forbidden',
			scope: 'content:read'
		});
	});

	// `current` answers `not_found`, which would tell it which ids exist.
	it('is refused for lacking the scope before anything looks the row up', async () => {
		const reader = await service(['content:read']);
		const missing = {
			id: randomUUID(),
			slug: 'never-made',
			updatedAt: new Date().toISOString(),
			published: false
		};
		expect(await caught(run('controls.update', reader, updateInput(missing)))).toMatchObject({
			code: 'forbidden',
			scope: 'content:write'
		});

		const existing = await newControl(await service(['content:write']));
		expect(
			await caught(
				run(
					'controls.update',
					reader,
					updateInput(existing, { published: true, slug: `${existing.slug}-x` })
				)
			)
		).toMatchObject({ code: 'forbidden', scope: 'content:write' });
	});

	it('needs content:publish for a publish, and never leaves a pending action', async () => {
		const writer = await service(['content:write']);
		const created = await newControl(writer);

		expect(
			await caught(run('controls.update', writer, updateInput(created, { published: true })))
		).toMatchObject({ code: 'forbidden', scope: 'content:publish' });
		expect(await controlRow(created.id)).toMatchObject({
			published: false,
			updatedAt: new Date(created.updatedAt)
		});

		const publisher = await service(['content:write', 'content:publish']);
		const published = (await run(
			'controls.update',
			publisher,
			updateInput(created, { published: true })
		)) as AdminControl;
		expect(published.published).toBe(true);
		expect((await controlRow(created.id)).published).toBe(true);
		expect(await pendingFor(created.id)).toEqual([]);
	});

	it('edits a published control’s text with content:write alone', async () => {
		const publisher = await service(['content:write', 'content:publish']);
		const created = await newControl(publisher);
		const published = (await run(
			'controls.update',
			publisher,
			updateInput(created, { published: true })
		)) as AdminControl;

		const writer = await service(['content:write']);
		const edited = (await run('controls.set_translations', writer, {
			id: published.id,
			expectedUpdatedAt: published.updatedAt,
			translations: { en: { title: 'Encryption at rest' } }
		})) as { titles: Record<string, string> };
		expect(edited.titles.en).toBe('Encryption at rest');
	});

	it('needs content:publish to give a dated update its first text', async () => {
		const { db, schema } = await modules();
		const publisher = await service(['content:write', 'content:publish']);
		const created = (await run('updates.create', publisher, {
			slug: `ops-service-${randomUUID().slice(0, 8)}`,
			kind: 'advisory'
		})) as { id: string; slug: string; updatedAt: string };
		posts.push(created.id);
		const dated = (await run('updates.update', publisher, {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			slug: created.slug,
			kind: 'advisory',
			publishedAt: '2030-01-01T08:00:00Z',
			subprocessors: []
		})) as { id: string; updatedAt: string };
		const input = {
			id: dated.id,
			expectedUpdatedAt: dated.updatedAt,
			translations: { de: { title: 'Hinweis', body: 'Text.' } }
		};

		expect(
			await caught(run('updates.set_translations', await service(['content:write']), input))
		).toMatchObject({ code: 'forbidden', scope: 'content:publish' });
		expect(
			await db
				.select()
				.from(schema.updatePostTranslation)
				.where(eq(schema.updatePostTranslation.postId, dated.id))
		).toEqual([]);
		await expect(run('updates.set_translations', publisher, input)).resolves.toMatchObject({
			titles: { de: 'Hinweis' }
		});
	});

	it('may not make a person’s judgement, whatever it holds', async () => {
		const actor = await service(ALL);
		const created = await newAnswer();
		await refusedOutright(
			run('answers.mark_reviewed', actor, {
				id: created.id,
				expectedUpdatedAt: created.updatedAt
			})
		);
		await refusedOutright(
			run('answers.set_auto_send', actor, {
				id: created.id,
				expectedUpdatedAt: created.updatedAt,
				approved: true
			})
		);
	});

	it('has no pending actions to read', async () => {
		const actor = await service(ALL);
		await refusedOutright(run('pending_actions.get', actor, { id: randomUUID() }));
	});

	it('is refused a never-mode operation, whatever it holds', async () => {
		const { runOperation, defineOperation } = await modules();
		let ran = false;
		const op = defineOperation({
			name: 'test_service.never',
			title: 'Never',
			summary: 'Never for a machine.',
			role: 'contributor',
			scope: 'content:write',
			agent: () => 'never',
			input: z.object({}),
			output: z.object({}),
			run: async () => {
				ran = true;
				return {};
			}
		});
		await refusedOutright(runOperation(op, await service(ALL), {}));
		expect(ran).toBe(false);
	});

	it('loses a scope, or everything, on the next call', async () => {
		const { db, store } = await modules();
		const actor = await service(['content:read', 'content:write']);
		await newControl(actor);

		const { updatedAt } = (await store.getPrincipal(db, actor.principalId))!;
		await store.updatePrincipal(db, {
			id: actor.principalId,
			expectedUpdatedAt: updatedAt.toISOString(),
			name: 'CRM sync',
			description: '',
			scopes: ['content:read'],
			labelIds: [],
			byStaffId: staffId
		});
		expect(await caught(newControl(actor))).toMatchObject({
			code: 'forbidden',
			scope: 'content:write'
		});
		await run('controls.list', actor, {});

		await store.setPrincipalDisabled(db, {
			id: actor.principalId,
			disabled: true,
			byStaffId: staffId
		});
		await refusedOutright(run('controls.list', actor, {}));
	});

	it('acts on what both its token and its grant allow', async () => {
		const actor = await service(['content:write'], ['content:read']);
		expect(await caught(newControl(actor))).toMatchObject({
			code: 'forbidden',
			scope: 'content:write'
		});
		expect(await caught(run('controls.list', actor, {}))).toMatchObject({
			code: 'forbidden',
			scope: 'content:read'
		});
	});

	it('writes its variants and outcomes as the service’s', async () => {
		const actor = await service(['content:write']);
		const created = await newAnswer();

		await run('answers.add_variant', actor, {
			id: created.id,
			locale: 'en',
			question: 'Is data encrypted at rest?'
		});
		expect(await variantsOf(created.id)).toEqual([
			expect.objectContaining({ question: 'Is data encrypted at rest?', source: 'service' })
		]);

		await run('answers.record_outcome', actor, {
			answerId: created.id,
			locale: 'en',
			question: 'Do you encrypt backups?',
			outcome: 'accepted'
		});
		const { db, schema } = await modules();
		const [outcome] = await db
			.select()
			.from(schema.answerOutcome)
			.where(eq(schema.answerOutcome.answerId, created.id));
		expect(outcome).toMatchObject({
			source: 'service',
			servicePrincipalId: actor.principalId,
			staffUserId: null
		});
	});

	it('a staff rejection keeps a service variant and deletes an agent one', async () => {
		const created = await newAnswer();
		await run('answers.add_variant', await service(['content:write']), {
			id: created.id,
			locale: 'en',
			question: 'Is data encrypted at rest?'
		});
		await run('answers.add_variant', await agent(), {
			id: created.id,
			locale: 'en',
			question: 'Are disks encrypted?'
		});

		for (const question of ['Is data encrypted at rest?', 'Are disks encrypted?']) {
			await run('answers.record_outcome', inConsole(), {
				answerId: created.id,
				locale: 'en',
				question,
				outcome: 'rejected_match'
			});
		}

		expect(await variantsOf(created.id)).toEqual([
			expect.objectContaining({ question: 'Is data encrypted at rest?', source: 'service' })
		]);
	});

	it('uploads a file as the principal, not as a person', async () => {
		const { db, schema } = await modules();
		const [category] = await db
			.insert(schema.documentCategory)
			.values({ slug: `ops-service-${randomUUID().slice(0, 8)}` })
			.returning({ id: schema.documentCategory.id });
		docCategories.push(category!.id);
		const actor = await service(['content:write']);
		const doc = (await run('documents.create', actor, {
			slug: `ops-service-${randomUUID().slice(0, 8)}`,
			categoryId: category!.id,
			tier: 'request'
		})) as { id: string };
		documents.push(doc.id);

		const pdf = await PDFDocument.create();
		pdf.addPage();
		const { fileId } = (await run('documents.upload_file', actor, {
			documentId: doc.id,
			locale: 'en',
			filename: 'report.pdf',
			contentBase64: Buffer.from(await pdf.save()).toString('base64'),
			validFrom: null,
			validUntil: null
		})) as { fileId: string };

		const [file] = await db
			.select()
			.from(schema.documentFile)
			.where(eq(schema.documentFile.id, fileId));
		expect(file).toMatchObject({
			uploadedByServicePrincipalId: actor.principalId,
			uploadedByStaffId: null
		});
	});
});
