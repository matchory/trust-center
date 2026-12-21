import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The document operations (operations spec §Operations), files excepted: the
 * console's actions, one to one, so their audit events are the console's
 * events, plus the concurrency check and the agent modes the console never
 * needed.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-documents-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
	const { getStorage, newStorageKey } = await import('../../src/lib/server/storage');
	return {
		db: getDb(),
		schema,
		getOperation,
		runOperation,
		confirmPendingAction,
		getStorage,
		newStorageKey
	};
}

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const documents: string[] = [];
const categories: string[] = [];
const groups: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	// Documents first: they reference the categories, and their group rows and
	// files cascade with them.
	if (documents.length > 0) {
		await db.delete(schema.document).where(inArray(schema.document.id, documents));
	}
	if (categories.length > 0) {
		await db.delete(schema.documentCategory).where(inArray(schema.documentCategory.id, categories));
	}
	if (groups.length > 0) {
		await db.delete(schema.accessGroup).where(inArray(schema.accessGroup.id, groups));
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

async function person(): Promise<string> {
	const { db } = await modules();
	const id = await seedStaff(db);
	staff.push(id);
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

type AdminDocument = {
	id: string;
	slug: string;
	categoryId: string;
	tier: string;
	status: string;
	position: number;
	updatedAt: string;
	groupIds: string[];
	files: Record<string, unknown>[];
	translations: { locale: string; title: string; summary: string | null }[];
};

async function newCategory(): Promise<string> {
	const { db, schema } = await modules();
	const [row] = await db
		.insert(schema.documentCategory)
		.values({ slug: `ops-docs-cat-${randomUUID().slice(0, 8)}` })
		.returning({ id: schema.documentCategory.id });
	categories.push(row!.id);
	return row!.id;
}

async function newGroup(): Promise<string> {
	const { db, schema } = await modules();
	const [row] = await db
		.insert(schema.accessGroup)
		.values({ slug: `ops-docs-grp-${randomUUID().slice(0, 8)}` })
		.returning({ id: schema.accessGroup.id });
	groups.push(row!.id);
	return row!.id;
}

async function newDocument(actor: Actor, tier = 'public'): Promise<AdminDocument> {
	const created = (await run('documents.create', actor, {
		slug: `ops-doc-${randomUUID().slice(0, 8)}`,
		categoryId: await newCategory(),
		tier
	})) as AdminDocument;
	documents.push(created.id);
	return created;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

function updateInput(current: AdminDocument, overrides: Record<string, unknown> = {}) {
	return {
		id: current.id,
		expectedUpdatedAt: current.updatedAt,
		slug: current.slug,
		categoryId: current.categoryId,
		tier: current.tier,
		groupIds: current.groupIds,
		...overrides
	};
}

const get = async (actor: Actor, id: string) =>
	(await run('documents.get', actor, { id })) as AdminDocument;

describe('document operations', () => {
	it('create writes document.created with the console meta; get exposes no storage keys', async () => {
		const id = await person();
		const created = await newDocument(inConsole(id), 'request');

		expect(created).toMatchObject({ tier: 'request', status: 'draft', groupIds: [], files: [] });
		const [event] = await events('document.created', created.id);
		expect(event).toMatchObject({
			actorId: id,
			meta: { slug: created.slug, tier: 'request' }
		});

		const { db, schema, getStorage, newStorageKey } = await modules();
		const stored = await getStorage().put(newStorageKey(), new Uint8Array([1, 2, 3]));
		await db.insert(schema.documentFile).values({
			documentId: created.id,
			locale: 'de',
			version: 1,
			storageKey: stored.key,
			sha256: stored.sha256,
			sizeBytes: 3,
			filename: 'a.pdf',
			contentType: 'application/pdf',
			isCurrent: true
		});
		const read = await get(inConsole(id), created.id);
		expect(read.files).toEqual([
			{
				id: expect.any(String),
				locale: 'de',
				version: 1,
				filename: 'a.pdf',
				sizeBytes: 3,
				pageCount: null,
				isCurrent: true
			}
		]);
		expect(JSON.stringify(read)).not.toContain(stored.key);
	});

	it('update writes document.updated with groupIds, and sets the access groups', async () => {
		const id = await person();
		const created = await newDocument(inConsole(id), 'request');
		const groupId = await newGroup();

		const updated = (await run(
			'documents.update',
			inConsole(id),
			updateInput(created, { groupIds: [groupId] })
		)) as AdminDocument;

		expect(updated).toMatchObject({ groupIds: [groupId] });
		const [event] = await events('document.updated', created.id);
		expect(event).toMatchObject({
			actorId: id,
			meta: {
				slug: created.slug,
				categoryId: created.categoryId,
				tier: 'request',
				groupIds: [groupId]
			}
		});
		expect(event!.meta).not.toHaveProperty('confirmedVia');
		// The order is `documents.reorder`'s, never an update's.
		expect(event!.meta).not.toHaveProperty('position');
	});

	it('moving a published document to the public tier through an agent needs confirmation; the same change on a draft runs', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const draft = await newDocument(inConsole(id), 'request');
		const published = await newDocument(inConsole(id), 'request');
		await run('documents.set_status', inConsole(id), {
			id: published.id,
			expectedUpdatedAt: published.updatedAt,
			status: 'published'
		});
		const live = await get(agent, published.id);

		expect(
			await caught(run('documents.update', agent, updateInput(live, { tier: 'public' })))
		).toMatchObject({ code: 'confirmation_required', pendingActionId: expect.any(String) });
		expect(
			await caught(
				run(
					'documents.update',
					agent,
					updateInput(live, { tier: 'public', slug: `${live.slug}-x` })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'tier' });
		expect((await get(agent, published.id)).tier).toBe('request');

		// A published document edited without crossing the public boundary runs.
		expect(
			await run('documents.update', agent, updateInput(live, { slug: `${live.slug}-x` }))
		).toMatchObject({ slug: `${live.slug}-x` });

		expect(
			await run('documents.update', agent, updateInput(draft, { tier: 'public' }))
		).toMatchObject({ tier: 'public' });
	});

	// `nda` to `request` lets a requester read it without the agreement: not
	// a public boundary, still the person's to confirm.
	it('any tier change of a published document through an agent needs confirmation', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newDocument(inConsole(id), 'nda');
		await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			status: 'published'
		});
		const live = await get(agent, created.id);

		const refusal = (await caught(
			run('documents.update', agent, updateInput(live, { tier: 'request' }))
		)) as { code: string; pendingActionId: string };
		expect(refusal.code).toBe('confirmation_required');
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(pending!.description).toBe(
			`Move the published document ${live.slug} from the nda tier to request`
		);
		expect((await get(agent, created.id)).tier).toBe('nda');
	});

	// A group decides who may request the document, and may carry an NDA.
	it('changing the access groups of a published gated document through an agent needs confirmation', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const [a, b] = [await newGroup(), await newGroup()];
		const created = await newDocument(inConsole(id), 'nda');
		await run('documents.update', inConsole(id), updateInput(created, { groupIds: [a] }));
		await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: (await get(agent, created.id)).updatedAt,
			status: 'published'
		});
		const live = await get(agent, created.id);

		const refusal = (await caught(
			run('documents.update', agent, updateInput(live, { groupIds: [a, b] }))
		)) as { code: string; pendingActionId: string };
		expect(refusal.code).toBe('confirmation_required');
		const [bSlug] = await db
			.select({ slug: schema.accessGroup.slug })
			.from(schema.accessGroup)
			.where(eq(schema.accessGroup.id, b));
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(pending!.description).toContain(bSlug!.slug);
		expect(
			await caught(
				run(
					'documents.update',
					agent,
					updateInput(live, { groupIds: [a, b], slug: `${live.slug}-x` })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'groupIds' });
		expect((await get(agent, created.id)).groupIds).toEqual([a]);

		// The same order, repeated: no change, so nothing to confirm.
		expect(
			await run('documents.update', agent, updateInput(live, { groupIds: [a, a] }))
		).toMatchObject({ groupIds: [a] });
	});

	it('a confirm-mode tier change with duplicated groupIds that drops a group is invalid', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const [a, b] = [await newGroup(), await newGroup()];
		const created = await newDocument(inConsole(id), 'request');
		await run('documents.update', inConsole(id), updateInput(created, { groupIds: [a, b] }));
		await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: (await get(agent, created.id)).updatedAt,
			status: 'published'
		});
		const live = await get(agent, created.id);

		expect(
			await caught(
				run('documents.update', agent, updateInput(live, { tier: 'public', groupIds: [a, a] }))
			)
		).toMatchObject({ code: 'invalid', field: 'tier' });
		expect((await get(agent, created.id)).groupIds.sort()).toEqual([a, b].sort());
	});

	it('the publish description says when it opens the document to every visitor', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		for (const [tier, text] of [
			['public', 'to every visitor'],
			['request', undefined]
		] as const) {
			const created = await newDocument(inConsole(id), tier);
			await caught(
				run('documents.set_status', agent, {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					status: 'published'
				})
			);
			const rows = await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.grantId, agent.via.grantId))
				// Without an order the newest row is wherever the heap had room.
				.orderBy(schema.pendingAction.createdAt);
			const description = rows.at(-1)!.description;
			if (text) expect(description).toContain(text);
			else expect(description).not.toContain('every visitor');
		}
	});

	// A change that waits, sent with a version the agent read before somebody
	// else's edit, is a conflict at once: queued, it would take a pending slot
	// and fail only when the person confirms it (`pinUpdatedAt`).
	it('a stale tier change through an agent is a conflict, and nothing waits', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const published = await newDocument(inConsole(id), 'request');
		await run('documents.set_status', inConsole(id), {
			id: published.id,
			expectedUpdatedAt: published.updatedAt,
			status: 'published'
		});
		const live = await get(agent, published.id);
		expect(
			await caught(
				run(
					'documents.update',
					agent,
					updateInput(live, { tier: 'public', expectedUpdatedAt: '2999-01-01T00:00:00.000Z' })
				)
			)
		).toMatchObject({
			code: 'conflict',
			field: 'expectedUpdatedAt'
		});
		const waiting = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.grantId, agent.via.grantId));
		expect(waiting).toEqual([]);
	});

	// A change that waits, sent with a version the agent read before somebody
	// else's edit, is a conflict at once: queued, it would take a pending slot
	// and fail only when the person confirms it (`pinUpdatedAt`).
	it('a stale set_status through an agent is a conflict, and nothing waits', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newDocument(inConsole(id));
		expect(
			await caught(
				run('documents.set_status', agent, {
					id: created.id,
					expectedUpdatedAt: '2999-01-01T00:00:00.000Z',
					status: 'published'
				})
			)
		).toMatchObject({
			code: 'conflict',
			field: 'expectedUpdatedAt'
		});
		const waiting = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.grantId, agent.via.grantId));
		expect(waiting).toEqual([]);
	});

	it('set_status through an agent needs confirmation; confirmed, it logs document.published with confirmedVia', async () => {
		const { db, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newDocument(inConsole(id));
		const input = { id: created.id, expectedUpdatedAt: created.updatedAt, status: 'published' };

		const refusal = (await caught(run('documents.set_status', agent, input))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal.code).toBe('confirmation_required');
		expect((await get(agent, created.id)).status).toBe('draft');

		const result = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(result.outcome).toBe('confirmed');
		expect((await get(agent, created.id)).status).toBe('published');
		const [event] = await events('document.published', created.id);
		expect(event).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { status: 'published', confirmedVia: 'console' }
		});
	});

	it('set_status draft logs document.unpublished, archived logs document.archived', async () => {
		const id = await person();
		const created = await newDocument(inConsole(id));
		const published = (await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			status: 'published'
		})) as AdminDocument;
		const drafted = (await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: published.updatedAt,
			status: 'draft'
		})) as AdminDocument;

		const [unpublished] = await events('document.unpublished', created.id);
		expect(unpublished).toMatchObject({ meta: { status: 'draft' } });
		expect(await events('document.archived', created.id)).toHaveLength(0);

		await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: drafted.updatedAt,
			status: 'archived'
		});
		const [archived] = await events('document.archived', created.id);
		expect(archived).toMatchObject({ meta: { status: 'archived' } });
	});

	// Agents send ids they made up. One that names nothing is the caller's
	// mistake on the field that named it, not a database error.
	it('a category or an access group that does not exist is invalid on that field', async () => {
		const id = await person();
		const created = await newDocument(inConsole(id), 'request');

		expect(
			await caught(
				run('documents.create', inConsole(id), {
					slug: `ops-doc-${randomUUID().slice(0, 8)}`,
					categoryId: randomUUID(),
					tier: 'public'
				})
			)
		).toMatchObject({ code: 'invalid', field: 'categoryId' });
		expect(
			await caught(
				run('documents.update', inConsole(id), updateInput(created, { categoryId: randomUUID() }))
			)
		).toMatchObject({ code: 'invalid', field: 'categoryId' });
		expect(
			await caught(
				run('documents.update', inConsole(id), updateInput(created, { groupIds: [randomUUID()] }))
			)
		).toMatchObject({ code: 'invalid', field: 'groupIds' });
	});

	// The log is append-only: "returned to draft" for a document that was a
	// draft all along would stay in it for good.
	it('set_status to the status a document already has writes nothing and records nothing', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newDocument(inConsole(id));
		const statusEvents = async () =>
			(
				await Promise.all(
					['document.published', 'document.archived', 'document.unpublished'].map((action) =>
						events(action, created.id)
					)
				)
			).flat();
		const set = async (actor: Actor, status: string) =>
			(await run('documents.set_status', actor, {
				id: created.id,
				expectedUpdatedAt: (await get(actor, created.id)).updatedAt,
				status
			})) as AdminDocument;

		let changes = 0;
		for (const status of ['draft', 'published', 'archived']) {
			// A draft is a draft already; the other two are reached first.
			if (status !== 'draft') {
				await set(inConsole(id), status);
				changes += 1;
			}
			expect(await statusEvents()).toHaveLength(changes);
			const before = await get(agent, created.id);

			// Asked again in the console, and by an agent, which is answered at once:
			// nothing changes, so there is nothing for its person to confirm.
			for (const actor of [inConsole(id), agent]) {
				expect(await set(actor, status)).toMatchObject({ status, updatedAt: before.updatedAt });
			}
			expect(await statusEvents()).toHaveLength(changes);
		}
		expect(
			await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.grantId, agent.via.grantId))
		).toHaveLength(0);

		// A real return to draft is still recorded, from archived as from published.
		await set(inConsole(id), 'draft');
		expect(await events('document.unpublished', created.id)).toHaveLength(1);
	});

	it('a pending set_status confirmed after an edit fails as stale', async () => {
		const { db, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newDocument(inConsole(id));
		const refusal = (await caught(
			run('documents.set_status', agent, {
				id: created.id,
				expectedUpdatedAt: created.updatedAt,
				status: 'published'
			})
		)) as { pendingActionId: string };

		await run(
			'documents.update',
			inConsole(id),
			updateInput(created, { slug: `${created.slug}-x` })
		);

		const result = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(result.outcome).toBe('failed');
		expect(result.error).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect((await get(agent, created.id)).status).toBe('draft');
		expect(await events('document.published', created.id)).toHaveLength(0);
	});

	it('stale expectedUpdatedAt on set_translations is a conflict', async () => {
		const id = await person();
		const created = await newDocument(inConsole(id));
		await run(
			'documents.update',
			inConsole(id),
			updateInput(created, { slug: `${created.slug}-x` })
		);

		expect(
			await caught(
				run('documents.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { de: { title: 'AVV' } }
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('document.translation.updated', created.id)).toHaveLength(0);
	});

	// The console's rule, with one required field: a locale without a title is
	// skipped, so a summary alone is never stored; a blank summary is null.
	it('set_translations stores a title with an optional summary, skips a locale without a title, and logs the locales', async () => {
		const id = await person();
		const created = await newDocument(inConsole(id));

		const result = (await run('documents.set_translations', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: { de: { title: 'AVV', summary: '' }, en: { title: ' ', summary: 'orphan' } }
		})) as AdminDocument;
		expect(result.translations).toEqual([{ locale: 'de', title: 'AVV', summary: null }]);
		const [event] = await events('document.translation.updated', created.id);
		expect(event).toMatchObject({ meta: { locales: ['de'] } });
	});

	it('delete refuses a published document with precondition', async () => {
		const id = await person();
		const created = await newDocument(inConsole(id));
		await run('documents.set_status', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			status: 'published'
		});

		expect(await caught(run('documents.delete', inConsole(id), { id: created.id }))).toMatchObject({
			code: 'precondition',
			detail: 'unpublish first'
		});
		expect((await get(inConsole(id), created.id)).status).toBe('published');
		expect(await events('document.deleted', created.id)).toHaveLength(0);
	});

	it('delete of a draft removes its stored objects and logs document.deleted naming the agent', async () => {
		const { db, schema, getStorage, newStorageKey } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newDocument(inConsole(id));
		const stored = await getStorage().put(newStorageKey(), new Uint8Array([9]));
		await db.insert(schema.documentFile).values({
			documentId: created.id,
			locale: 'de',
			version: 1,
			storageKey: stored.key,
			sha256: stored.sha256,
			sizeBytes: 1,
			filename: 'b.pdf',
			contentType: 'application/pdf',
			isCurrent: true
		});

		expect(await run('documents.delete', agent, { id: created.id })).toEqual({ deleted: true });

		expect(await getStorage().stat(stored.key)).toBeNull();
		const [event] = await events('document.deleted', created.id);
		expect(event).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { files: 1 }
		});
		expect(await caught(run('documents.get', agent, { id: created.id }))).toMatchObject({
			code: 'not_found'
		});
		expect(await caught(run('documents.delete', agent, { id: created.id }))).toMatchObject({
			code: 'not_found'
		});
	});

	// What Postgres would refuse, or store without limit, is refused before it
	// is asked (see controls.update).
	it("access groups beyond their bound are invalid; an old client's position is ignored", async () => {
		const id = await person();
		const created = await newDocument(inConsole(id), 'request');

		// `position` left the input (documents.reorder owns the order): an old
		// client's is stripped, and the document keeps its place.
		expect(
			await run(
				'documents.update',
				inConsole(id),
				updateInput(created, { position: 3_000_000_000 })
			)
		).toMatchObject({ position: created.position });
		expect(
			await caught(
				run(
					'documents.update',
					inConsole(id),
					updateInput(created, { groupIds: Array.from({ length: 201 }, () => randomUUID()) })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'groupIds' });
	});
});

// The console names things, it does not slug them (12 Dec 2026): a document is
// created from its title, and every sentence about it quotes the title.
describe('a document is named by its title', () => {
	const title = () => `Penetration test report ${randomUUID().slice(0, 8)}`;

	it('a create with a title and no slug makes the slug from the default-locale title', async () => {
		const id = await person();
		const name = title();
		const created = (await run('documents.create', inConsole(id), {
			categoryId: await newCategory(),
			tier: 'request',
			translations: { de: { title: name, summary: 'Kurz' }, en: { title: `${name} (en)` } }
		})) as AdminDocument & { titles: Record<string, string> };
		documents.push(created.id);

		expect(created.slug).toBe(name.toLowerCase().replace(/ /g, '-'));
		expect(created.titles).toEqual({ de: name, en: `${name} (en)` });
		expect(created.translations).toContainEqual({ locale: 'de', title: name, summary: 'Kurz' });
		const [event] = await events('document.created', created.id);
		expect(event?.meta).toEqual({ slug: created.slug, name, tier: 'request' });
	});

	it('a second document with the same title gets the next free slug', async () => {
		const id = await person();
		const name = title();
		const categoryId = await newCategory();
		const first = (await run('documents.create', inConsole(id), {
			categoryId,
			tier: 'public',
			translations: { de: { title: name } }
		})) as AdminDocument;
		const second = (await run('documents.create', inConsole(id), {
			categoryId,
			tier: 'public',
			translations: { de: { title: name } }
		})) as AdminDocument;
		documents.push(first.id, second.id);

		expect(second.slug).toBe(`${first.slug}-2`);
	});

	it('a create with neither a slug nor a title is invalid on slug', async () => {
		const id = await person();
		expect(
			await caught(
				run('documents.create', inConsole(id), { categoryId: await newCategory(), tier: 'public' })
			)
		).toMatchObject({ code: 'invalid', field: 'slug' });
	});

	it('the sentence a person confirms quotes the title, not the slug', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const name = title();
		const created = (await run('documents.create', agent, {
			categoryId: await newCategory(),
			tier: 'request',
			translations: { de: { title: `${name} (de)` }, en: { title: name } }
		})) as AdminDocument;
		documents.push(created.id);

		const refusal = (await caught(
			run('documents.set_status', agent, {
				id: created.id,
				expectedUpdatedAt: created.updatedAt,
				status: 'published'
			})
		)) as { pendingActionId: string };
		const { db, schema } = await modules();
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		// The caller's locale is `en` (see `run`).
		expect(pending?.description).toBe(`Publish the document “${name}”`);
	});

	it('the update and translation events name the document as it reads', async () => {
		const id = await person();
		const name = title();
		const created = (await run('documents.create', inConsole(id), {
			categoryId: await newCategory(),
			tier: 'public',
			translations: { de: { title: name } }
		})) as AdminDocument;
		documents.push(created.id);

		const renamed = (await run('documents.set_translations', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: { de: { title: `${name} v2` } }
		})) as AdminDocument;
		const [translated] = await events('document.translation.updated', created.id);
		expect(translated?.meta).toEqual({ name: `${name} v2`, locales: ['de'] });

		await run(
			'documents.update',
			inConsole(id),
			updateInput(renamed, { slug: `${created.slug}-2` })
		);
		const [updated] = await events('document.updated', created.id);
		expect(updated?.meta).toMatchObject({ slug: `${created.slug}-2`, name: `${name} v2` });
	});

	it('the delete event names the document as it read, beside its file count', async () => {
		const id = await person();
		const name = title();
		const created = (await run('documents.create', inConsole(id), {
			categoryId: await newCategory(),
			tier: 'request',
			translations: { de: { title: name } }
		})) as AdminDocument;

		expect(await run('documents.delete', inConsole(id), { id: created.id })).toEqual({
			deleted: true
		});
		const [event] = await events('document.deleted', created.id);
		expect(event?.meta).toEqual({ name, files: 0 });
	});
});
