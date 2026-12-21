import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The control operations (operations spec §Operations): the console's actions,
 * one to one, so their audit events are the console's events, plus the
 * concurrency check and the agent modes the console never needed.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-controls-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
	const { createControlGroup } = await import('../../src/lib/server/content/controls');
	return {
		db: getDb(),
		schema,
		getOperation,
		runOperation,
		confirmPendingAction,
		createControlGroup
	};
}

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const controls: string[] = [];
const groups: string[] = [];
const categories: string[] = [];
let groupId: string;

beforeAll(async () => {
	const { db, createControlGroup } = await modules();
	groupId = await createControlGroup(db, { slug: `ops-controls-${randomUUID().slice(0, 8)}` });
	groups.push(groupId);
});

afterAll(async () => {
	const { db, schema } = await modules();
	if (controls.length > 0)
		await db.delete(schema.control).where(inArray(schema.control.id, controls));
	// Deleting the category cascades to its documents and their evidence links.
	if (categories.length > 0) {
		await db.delete(schema.documentCategory).where(inArray(schema.documentCategory.id, categories));
	}
	if (groups.length > 0) {
		await db.delete(schema.controlGroup).where(inArray(schema.controlGroup.id, groups));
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

type AdminControl = { id: string; slug: string; updatedAt: string; published: boolean };

async function newControl(actor: Actor): Promise<AdminControl> {
	const created = (await run('controls.create', actor, {
		slug: `ops-control-${randomUUID().slice(0, 8)}`,
		groupId,
		status: 'implemented'
	})) as AdminControl;
	controls.push(created.id);
	return created;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

function updateInput(current: AdminControl, overrides: Record<string, unknown> = {}) {
	return {
		id: current.id,
		expectedUpdatedAt: current.updatedAt,
		slug: current.slug,
		groupId,
		status: 'implemented',
		published: false,
		evidence: [],
		...overrides
	};
}

describe('control operations', () => {
	it('create writes control.created and returns the admin shape', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		expect(created).toMatchObject({ published: false, updatedAt: expect.any(String) });
		const [event] = await events('control.created', created.id);
		expect(event).toMatchObject({ actorId: id, meta: { slug: created.slug } });
	});

	it('update writes control.updated with evidenceIds, as the console does', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		const updated = (await run(
			'controls.update',
			inConsole(id),
			updateInput(created, { status: 'planned' })
		)) as { status: string; updatedAt: string };

		expect(updated.status).toBe('planned');
		expect(updated.updatedAt).not.toBe(created.updatedAt);
		const [event] = await events('control.updated', created.id);
		expect(event).toMatchObject({
			actorId: id,
			meta: {
				slug: created.slug,
				groupId,
				status: 'planned',
				published: false,
				evidenceIds: []
			}
		});
	});

	it('a stale update is a conflict with reason stale', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));
		await run('controls.update', inConsole(id), updateInput(created, { status: 'planned' }));

		// The agent still holds the first copy.
		expect(
			await caught(
				run('controls.update', inConsole(id), updateInput(created, { status: 'not_applicable' }))
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt', reason: 'stale' });
		expect(await events('control.updated', created.id)).toHaveLength(1);
		const current = (await run('controls.get', inConsole(id), { id: created.id })) as {
			status: string;
		};
		expect(current.status).toBe('planned');
	});

	// Agents send ids they made up; one that names nothing is the caller's
	// mistake, said as one, not a database error.
	it('a group that does not exist is invalid, not a fault', async () => {
		const id = await person();
		expect(
			await caught(
				run('controls.create', inConsole(id), {
					slug: `ops-control-${randomUUID().slice(0, 8)}`,
					groupId: randomUUID()
				})
			)
		).toMatchObject({ code: 'invalid', field: 'groupId' });
	});

	// And on the field that named it, so a form marks that field.
	it('an update naming a group or an evidence document that does not exist is invalid on that field', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		expect(
			await caught(
				run('controls.update', inConsole(id), updateInput(created, { groupId: randomUUID() }))
			)
		).toMatchObject({ code: 'invalid', field: 'groupId' });
		expect(
			await caught(
				run('controls.update', inConsole(id), updateInput(created, { evidence: [randomUUID()] }))
			)
		).toMatchObject({ code: 'invalid', field: 'evidence' });
	});

	// What Postgres would refuse is refused before it is asked: a database
	// error is a fault, and its message is no answer to give an agent.
	it('a NUL in text is invalid, not a fault', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		expect(
			await caught(
				run('controls.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { en: { title: 'Encryption\u0000at rest' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'translations.en.title' });
	});

	it('text and evidence beyond their bounds are invalid', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		expect(
			await caught(
				run('controls.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { en: { title: 'x'.repeat(20_001) } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'translations.en.title' });
		expect(
			await caught(
				run(
					'controls.update',
					inConsole(id),
					updateInput(created, { evidence: Array.from({ length: 201 }, () => randomUUID()) })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'evidence' });
		// At the bound it is the console's rules again, not the schema's.
		expect(
			await run('controls.set_translations', inConsole(id), {
				id: created.id,
				expectedUpdatedAt: created.updatedAt,
				translations: { en: { title: 'x'.repeat(20_000) } }
			})
		).toMatchObject({ titles: { en: 'x'.repeat(20_000) } });
	});

	it('taken slug is a conflict on slug', async () => {
		const id = await person();
		const first = await newControl(inConsole(id));
		const second = await newControl(inConsole(id));

		expect(
			await caught(run('controls.update', inConsole(id), updateInput(second, { slug: first.slug })))
		).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	// A change that waits, sent with a version the agent read before somebody
	// else's edit, is a conflict at once: queued, it would take a pending slot
	// and fail only when the person confirms it (`pinUpdatedAt`).
	it('a stale publish through an agent is a conflict with reason stale, and nothing waits', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(agent);
		expect(
			await caught(
				run(
					'controls.update',
					agent,
					updateInput(created, {
						published: true,
						expectedUpdatedAt: '2999-01-01T00:00:00.000Z'
					})
				)
			)
		).toMatchObject({
			code: 'conflict',
			field: 'expectedUpdatedAt',
			reason: 'stale'
		});
		const waiting = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.grantId, agent.via.grantId));
		expect(waiting).toEqual([]);
	});

	it('publishing through an agent needs confirmation', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(agent);

		expect(
			await caught(run('controls.update', agent, updateInput(created, { published: true })))
		).toMatchObject({ code: 'confirmation_required', pendingActionId: expect.any(String) });
		const current = (await run('controls.get', agent, { id: created.id })) as AdminControl;
		expect(current.published).toBe(false);
	});

	// What the person confirms is what the description says (review finding):
	// a publish that also rewrites the control would apply changes nobody saw.
	it('a publish through an agent that changes anything else is refused, and nothing waits', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(agent);

		expect(
			await caught(
				run(
					'controls.update',
					agent,
					updateInput(created, { published: true, slug: `${created.slug}-x` })
				)
			)
		).toMatchObject({ code: 'invalid' });
		const waiting = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.grantId, agent.via.grantId));
		expect(waiting).toEqual([]);
	});

	it('publishing with duplicated evidence that drops a document is invalid', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const [category] = await db
			.insert(schema.documentCategory)
			.values({ slug: `ops-controls-cat-${randomUUID().slice(0, 8)}` })
			.returning({ id: schema.documentCategory.id });
		categories.push(category!.id);
		const docs: string[] = [];
		for (const n of [1, 2]) {
			const [row] = await db
				.insert(schema.document)
				.values({
					slug: `ops-controls-doc-${n}-${randomUUID().slice(0, 8)}`,
					categoryId: category!.id
				})
				.returning({ id: schema.document.id });
			docs.push(row!.id);
		}
		const created = await newControl(inConsole(id));
		const withEvidence = (await run(
			'controls.update',
			inConsole(id),
			updateInput(created, { evidence: docs })
		)) as AdminControl;

		expect(
			await caught(
				run(
					'controls.update',
					agent,
					updateInput(withEvidence, { published: true, evidence: [docs[0], docs[0]] })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'published' });
	});

	// The portal shows a control that is published and in a shown status, so
	// on a published control the status is a second way to withdraw it.
	it('a status that takes a published control off the portal waits for confirmation', async () => {
		const { db, schema } = await modules();
		const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(inConsole(id));
		const published = (await run(
			'controls.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminControl;

		const refusal = (await caught(
			run(
				'controls.update',
				agent,
				updateInput(published, { published: true, status: 'not_applicable' })
			)
		)) as { code: string; pendingActionId: string };

		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [waiting] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(waiting!.description).toBe(
			`Set the published control ${created.slug} to not applicable, which takes it off the portal`
		);
		expect(await run('controls.get', agent, { id: created.id })).toMatchObject({
			status: 'implemented',
			updatedAt: published.updatedAt
		});

		expect(
			await confirmPendingAction(db, { id: waiting!.id, staffId: id, via: 'console' })
		).toEqual({ outcome: 'confirmed' });
		const hidden = (await run('controls.get', agent, { id: created.id })) as AdminControl;
		expect(hidden).toMatchObject({ status: 'not_applicable', published: true });

		// And back: showing it again is the same decision.
		const back = (await caught(
			run('controls.update', agent, updateInput(hidden, { published: true, status: 'planned' }))
		)) as { code: string; pendingActionId: string };
		expect(back).toMatchObject({ code: 'confirmation_required' });
		const [showing] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, back.pendingActionId));
		expect(showing!.description).toBe(
			`Set the published control ${created.slug} to planned, which shows it on the portal`
		);
		expect(await run('controls.get', agent, { id: created.id })).toMatchObject({
			status: 'not_applicable'
		});
	});

	it('a status change that also changes anything else on a published control is refused', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(inConsole(id));
		const published = (await run(
			'controls.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminControl;

		expect(
			await caught(
				run(
					'controls.update',
					agent,
					updateInput(published, {
						published: true,
						status: 'not_applicable',
						slug: `${created.slug}-x`
					})
				)
			)
		).toMatchObject({ code: 'invalid', field: 'status' });
		expect(
			await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.grantId, agent.via.grantId))
		).toEqual([]);
	});

	it('a status change between shown statuses on a published control runs', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(inConsole(id));
		const published = (await run(
			'controls.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminControl;

		expect(
			await run(
				'controls.update',
				agent,
				updateInput(published, { published: true, status: 'in_progress' })
			)
		).toMatchObject({ status: 'in_progress', published: true });
	});

	it('an unpublished control changes status through an agent with nobody asked', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(agent);

		expect(
			await run('controls.update', agent, updateInput(created, { status: 'not_applicable' }))
		).toMatchObject({ status: 'not_applicable', published: false });
	});

	it('deleting a published control through an agent needs confirmation', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(inConsole(id));
		// The newly created control's status is implemented; the console
		// publishes it, changing nothing else.
		await run('controls.update', inConsole(id), updateInput(created, { published: true }));

		const refusal = (await caught(run('controls.delete', agent, { id: created.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal.code).toBe('confirmation_required');
		expect(await run('controls.get', agent, { id: created.id })).toMatchObject({
			published: true
		});
		// A confirmed delete is audited as the person's, naming the agent and the
		// surface that confirmed (operations spec §Agent modes).
		const { confirmPendingAction, db } = await modules();
		const confirmed = await confirmPendingAction(db, {
			id: refusal.pendingActionId,
			staffId: id,
			via: 'console'
		});
		expect(confirmed.outcome).toBe('confirmed');
		const [deleted] = await events('control.deleted', created.id);
		expect(deleted).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { confirmedVia: 'console' }
		});
	});

	// The description names the slug as it was when the agent asked. Renamed to
	// something that reads as junk for the asking and renamed back, the person
	// would confirm deleting a control they never saw named.
	it('a pending delete fails as stale once the control changed, and deletes nothing', async () => {
		const { db, schema } = await modules();
		const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(inConsole(id));
		const published = (await run(
			'controls.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminControl;
		const junk = `tmp-test-${randomUUID().slice(0, 8)}`;
		const renamed = (await run(
			'controls.update',
			agent,
			updateInput(published, { published: true, slug: junk })
		)) as AdminControl;

		// A version the agent sends must be the current one: a made-up one is a
		// conflict, not a request. Sent none, the server's own read is pinned.
		expect(
			await caught(
				run('controls.delete', agent, {
					id: created.id,
					expectedUpdatedAt: '2999-01-01T00:00:00.000Z'
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		const refusal = (await caught(run('controls.delete', agent, { id: created.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [waiting] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(waiting).toMatchObject({
			description: `Delete the published control ${junk}`,
			input: { id: created.id, expectedUpdatedAt: renamed.updatedAt }
		});

		await run(
			'controls.update',
			agent,
			updateInput(renamed, { published: true, slug: created.slug })
		);

		const result = await confirmPendingAction(db, {
			id: waiting!.id,
			staffId: id,
			via: 'console'
		});
		expect(result).toMatchObject({
			outcome: 'failed',
			error: { code: 'conflict', field: 'expectedUpdatedAt' }
		});
		expect(await run('controls.get', agent, { id: created.id })).toMatchObject({
			slug: created.slug,
			published: true
		});
		expect(await events('control.deleted', created.id)).toHaveLength(0);
	});

	it('a pending delete of a control nobody changed since runs when confirmed', async () => {
		const { db } = await modules();
		const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(inConsole(id));
		await run('controls.update', inConsole(id), updateInput(created, { published: true }));

		const refusal = (await caught(run('controls.delete', agent, { id: created.id }))) as {
			pendingActionId: string;
		};

		expect(
			await confirmPendingAction(db, {
				id: refusal.pendingActionId,
				staffId: id,
				via: 'console'
			})
		).toEqual({ outcome: 'confirmed' });
		expect(await events('control.deleted', created.id)).toHaveLength(1);
	});

	it('deleting an unpublished control through an agent runs', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(agent);

		expect(await run('controls.delete', agent, { id: created.id })).toEqual({ deleted: true });
	});

	it('an unpublished edit through an agent runs', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newControl(agent);

		await run('controls.update', agent, updateInput(created, { status: 'planned' }));

		const [event] = await events('control.updated', created.id);
		expect(event).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			actorClientHost: 'agent.example'
		});
	});

	// A control has one required field, so it cannot be half-filled: the
	// console's rule skips a locale whose required fields are all empty, and a
	// description alone is that. The half-filled refusal is pinned on answers,
	// which require two fields.
	it('set_translations skips a locale with no title, as the console does', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		const result = (await run('controls.set_translations', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: { en: { title: 'Encryption at rest' }, de: { description: 'Nur Text' } }
		})) as { titles: Record<string, string> };

		expect(result.titles).toEqual({ en: 'Encryption at rest' });
	});

	it('set_translations writes control.translation.updated with the locales written', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		const result = (await run('controls.set_translations', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: {
				en: { title: 'Encryption at rest', description: '' },
				de: { title: 'Verschlüsselung im Ruhezustand' }
			}
		})) as { titles: Record<string, string> };

		expect(result.titles).toEqual({
			en: 'Encryption at rest',
			de: 'Verschlüsselung im Ruhezustand'
		});
		const [event] = await events('control.translation.updated', created.id);
		expect(event).toMatchObject({ meta: { locales: ['de', 'en'] } });
	});

	it('set_translations refuses a locale the deployment does not enable', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		expect(
			await caught(
				run('controls.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { fr: { title: 'Chiffrement' } }
				})
			)
		).toMatchObject({ code: 'invalid', locale: 'fr' });
	});

	it('get returns the admin shape including updatedAt', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		expect(await run('controls.get', inConsole(id), { id: created.id })).toMatchObject({
			id: created.id,
			slug: created.slug,
			groupId,
			status: 'implemented',
			published: false,
			evidenceDocumentIds: [],
			updatedAt: created.updatedAt
		});
		expect(await caught(run('controls.get', inConsole(id), { id: randomUUID() }))).toMatchObject({
			code: 'not_found'
		});
	});

	it('list includes the control', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		const list = (await run('controls.list', inConsole(id), {})) as { id: string }[];
		expect(list.map((row) => row.id)).toContain(created.id);
	});

	it('delete writes control.deleted, and a second delete is not_found', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		expect(await run('controls.delete', inConsole(id), { id: created.id })).toEqual({
			deleted: true
		});
		expect(await events('control.deleted', created.id)).toHaveLength(1);
		expect(await caught(run('controls.delete', inConsole(id), { id: created.id }))).toMatchObject({
			code: 'not_found'
		});
		expect(await events('control.deleted', created.id)).toHaveLength(1);
	});
});

// The console names things, it does not slug them (12 Dec 2026): a control is
// created from its title, and every sentence about it quotes the title.
describe('a control is named by its title', () => {
	const title = () => `Encrypted backups ${randomUUID().slice(0, 8)}`;

	it('a create with a title and no slug makes the slug from the default-locale title', async () => {
		const id = await person();
		const name = title();
		const created = (await run('controls.create', inConsole(id), {
			groupId,
			translations: { de: { title: name }, en: { title: `${name} (en)` } }
		})) as AdminControl & { titles: Record<string, string> };
		controls.push(created.id);

		expect(created.slug).toBe(name.toLowerCase().replace(/ /g, '-'));
		expect(created.titles).toEqual({ de: name, en: `${name} (en)` });
		const [event] = await events('control.created', created.id);
		expect(event?.meta).toMatchObject({ slug: created.slug, name });
	});

	it('a second control with the same title gets the next free slug', async () => {
		const id = await person();
		const name = title();
		const first = (await run('controls.create', inConsole(id), {
			groupId,
			translations: { de: { title: name } }
		})) as AdminControl;
		const second = (await run('controls.create', inConsole(id), {
			groupId,
			translations: { de: { title: name } }
		})) as AdminControl;
		controls.push(first.id, second.id);

		expect(second.slug).toBe(`${first.slug}-2`);
	});

	it('a create with neither a slug nor a title is invalid on slug', async () => {
		const id = await person();
		expect(await caught(run('controls.create', inConsole(id), { groupId }))).toMatchObject({
			code: 'invalid',
			field: 'slug'
		});
	});

	it('the sentence a person confirms quotes the title, not the slug', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const name = title();
		const created = (await run('controls.create', agent, {
			groupId,
			status: 'implemented',
			translations: { de: { title: `${name} (de)` }, en: { title: name } }
		})) as AdminControl;
		controls.push(created.id);

		const refusal = (await caught(
			run('controls.update', agent, updateInput(created, { published: true }))
		)) as { pendingActionId: string };
		const { db, schema } = await modules();
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		// The caller's locale is `en` (see `run`).
		expect(pending?.description).toBe(`Publish the control “${name}”`);
	});

	it('the delete event names the control as it read', async () => {
		const id = await person();
		const name = title();
		const created = (await run('controls.create', inConsole(id), {
			groupId,
			translations: { de: { title: name } }
		})) as AdminControl;
		controls.push(created.id);

		await run('controls.delete', inConsole(id), { id: created.id });
		const [event] = await events('control.deleted', created.id);
		expect(event?.meta).toEqual({ name });
	});
});

// Order is the list's, not the control's (console editor spec): one call
// writes a group's whole order, and no control's version moves with it.
describe('controls.reorder', () => {
	type Row = { id: string; slug: string; position: number; updatedAt: string };

	async function groupOf(actor: Actor, titles: string[]) {
		const group = (await run('control_groups.create', actor, {
			slug: `ops-reorder-${randomUUID().slice(0, 8)}`,
			translations: { en: { name: 'Access' } }
		})) as { id: string };
		groups.push(group.id);
		const rows: Row[] = [];
		for (const [index, title] of titles.entries()) {
			const created = (await run('controls.create', actor, {
				slug: `ops-reorder-${index}-${randomUUID().slice(0, 8)}`,
				groupId: group.id,
				status: 'implemented',
				translations: { en: { title } }
			})) as Row;
			controls.push(created.id);
			rows.push(created);
		}
		return { groupId: group.id, rows };
	}

	async function read(actor: Actor, ids: string[]) {
		return Promise.all(ids.map((id) => run('controls.get', actor, { id }) as Promise<Row>));
	}

	it('a new control goes after every other in its group, whatever other groups hold', async () => {
		const id = await person();
		await groupOf(inConsole(id), ['X', 'Y', 'Z', 'W']);
		const { rows } = await groupOf(inConsole(id), ['A', 'B', 'C']);
		expect(
			(
				await read(
					inConsole(id),
					rows.map((row) => row.id)
				)
			).map((row) => row.position)
		).toEqual([0, 1, 2]);
	});

	it('reorder writes the order and leaves every version alone', async () => {
		const id = await person();
		const { groupId: group, rows } = await groupOf(inConsole(id), ['A', 'B', 'C']);
		const [a, b, c] = await read(
			inConsole(id),
			rows.map((row) => row.id)
		);

		await run('controls.reorder', inConsole(id), { groupId: group, ids: [c!.id, a!.id, b!.id] });

		const [a2, b2, c2] = await read(inConsole(id), [a!.id, b!.id, c!.id]);
		expect([c2!.position, a2!.position, b2!.position]).toEqual([0, 1, 2]);
		expect([a2!.updatedAt, b2!.updatedAt, c2!.updatedAt]).toEqual([
			a!.updatedAt,
			b!.updatedAt,
			c!.updatedAt
		]);
		const [event] = await events('control.reordered', group);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'control_group',
			meta: { ids: [c!.id, a!.id, b!.id] }
		});
	});

	it('reorder refuses a list that is not exactly the group controls', async () => {
		const id = await person();
		const { groupId: group, rows } = await groupOf(inConsole(id), ['A', 'B', 'C']);
		const { rows: others } = await groupOf(inConsole(id), ['X']);
		const [a, b, c] = rows.map((row) => row.id);
		const before = (await read(inConsole(id), [a!, b!, c!])).map((row) => row.position);

		for (const ids of [
			[c, a],
			[c, a, b, others[0]!.id],
			[c, a, a, b]
		]) {
			expect(
				await caught(run('controls.reorder', inConsole(id), { groupId: group, ids })),
				JSON.stringify(ids)
			).toMatchObject({ code: 'precondition', field: 'ids' });
		}
		expect((await read(inConsole(id), [a!, b!, c!])).map((row) => row.position)).toEqual(before);
		expect(await events('control.reordered', group)).toEqual([]);
	});

	it('an agent reorder is allowed, and waits when controls are under review and a published control moves', async () => {
		const { db, schema } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		const { groupId: group, rows } = await groupOf(inConsole(id), ['A', 'B', 'C']);
		const [a, b, c] = rows.map((row) => row.id);

		// Review off: the agent reorders at once.
		await run('controls.reorder', agent, { groupId: group, ids: [b, a, c] });
		expect(await events('control.reordered', group)).toHaveLength(1);

		const [current] = await read(inConsole(id), [a!]);
		await run('controls.update', inConsole(id), {
			id: a,
			expectedUpdatedAt: current!.updatedAt,
			slug: rows[0]!.slug,
			groupId: group,
			status: 'implemented',
			published: true,
			evidence: []
		});

		await setReviewedTypes(db, ['controls']);
		try {
			const refusal = (await caught(
				run('controls.reorder', agent, { groupId: group, ids: [c, b, a] })
			)) as { code: string; pendingActionId: string };
			expect(refusal).toMatchObject({ code: 'confirmation_required' });
			const [waiting] = await db
				.select({ description: schema.pendingAction.description })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(waiting!.description).toBe(
				'Reorder the controls of group \u201cAccess\u201d: \u201cC\u201d, \u201cB\u201d, \u201cA\u201d'
			);
			expect(await events('control.reordered', group)).toHaveLength(1);
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	/** A group of A, B, C with A published, and controls under review. */
	async function reviewedGroup(id: string) {
		const { db } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const { groupId: group, rows } = await groupOf(inConsole(id), ['A', 'B', 'C']);
		const [current] = await read(inConsole(id), [rows[0]!.id]);
		await run('controls.update', inConsole(id), {
			id: rows[0]!.id,
			expectedUpdatedAt: current!.updatedAt,
			slug: rows[0]!.slug,
			groupId: group,
			status: 'implemented',
			published: true,
			evidence: []
		});
		await setReviewedTypes(db, ['controls']);
		return { group, ids: rows.map((row) => row.id) };
	}

	async function positionsOf(id: string, ids: string[]) {
		return (await read(inConsole(id), ids)).map((row) => row.position);
	}

	// A list that can never apply is refused when the agent sends it, never
	// queued for a person to confirm a sentence about ids the group lacks.
	it("under review, an agent's list that is not the group's controls is refused at once, and nothing waits", async () => {
		const { db, schema } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { group, ids } = await reviewedGroup(id);
			const [a, b, c] = ids as [string, string, string];
			for (const wrong of [
				[c, a],
				[c, b, a, randomUUID()],
				[c, b, a, a]
			]) {
				expect(
					await caught(run('controls.reorder', agent, { groupId: group, ids: wrong })),
					JSON.stringify(wrong)
				).toMatchObject({ code: 'precondition', field: 'ids' });
			}
			expect(
				await db
					.select()
					.from(schema.pendingAction)
					.where(eq(schema.pendingAction.grantId, agent.via.grantId))
			).toEqual([]);
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	it('under review, a reorder that moves only unpublished controls runs at once', async () => {
		const { db } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { group, ids } = await reviewedGroup(id);
			const [a, b, c] = ids;
			// Created in order A, B, C, each after the last: A first.
			await run('controls.reorder', agent, { groupId: group, ids: [a, c, b] });
			expect(await positionsOf(id, [a!, c!, b!])).toEqual([0, 1, 2]);
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	it('a confirmed pending reorder applies, and its event carries the confirmation', async () => {
		const { db, confirmPendingAction } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { group, ids } = await reviewedGroup(id);
			const [a, b, c] = ids;
			const refusal = (await caught(
				run('controls.reorder', agent, { groupId: group, ids: [c, b, a] })
			)) as { pendingActionId: string };

			expect(
				await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
			).toEqual({ outcome: 'confirmed' });
			expect(await positionsOf(id, [c!, b!, a!])).toEqual([0, 1, 2]);
			const [event] = await events('control.reordered', group);
			expect(event?.meta).toEqual({
				name: 'Access',
				ids: [c, b, a],
				confirmedVia: 'console',
				confirmedBy: id,
				pendingActionId: refusal.pendingActionId
			});
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	it('a pending reorder confirmed after a person reordered the group fails as a conflict', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { group, ids } = await reviewedGroup(id);
			const [a, b, c] = ids;
			const refusal = (await caught(
				run('controls.reorder', agent, { groupId: group, ids: [c, b, a] })
			)) as { pendingActionId: string };
			const [waiting] = await db
				.select({ input: schema.pendingAction.input })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(waiting!.input).toMatchObject({ expectedOrder: [a, b, c] });

			// The person orders the group otherwise in the console meanwhile.
			await run('controls.reorder', inConsole(id), { groupId: group, ids: [b, a, c] });

			expect(
				await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
			).toMatchObject({ outcome: 'failed', error: { code: 'conflict', field: 'expectedOrder' } });
			expect(await positionsOf(id, [b!, a!, c!])).toEqual([0, 1, 2]);
			expect(await events('control.reordered', group)).toHaveLength(1);

			// An agent that sends the order it read before that change is refused
			// at once, and nothing waits.
			expect(
				await caught(
					run('controls.reorder', agent, {
						groupId: group,
						ids: [c, b, a],
						expectedOrder: [a, b, c]
					})
				)
			).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	// zod strips what a schema does not name, so an old client that still
	// sends a position is not broken: it just stops moving rows.
	it('update ignores a position it is sent', async () => {
		const id = await person();
		const created = await newControl(inConsole(id));

		const updated = (await run(
			'controls.update',
			inConsole(id),
			updateInput(created, { status: 'planned', position: 9 })
		)) as { position: number; status: string };

		expect(updated).toMatchObject({
			status: 'planned',
			position: (created as unknown as { position: number }).position
		});
	});
});
