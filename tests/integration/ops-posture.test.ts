import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The posture statement operations (operations spec §Operations): the console's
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-posture-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
	return { db: getDb(), schema, getOperation, runOperation, confirmPendingAction };
}

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const statements: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	if (statements.length > 0) {
		await db.delete(schema.postureStatement).where(inArray(schema.postureStatement.id, statements));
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

type AdminPosture = {
	id: string;
	slug: string;
	status: string;
	linkKind: string;
	linkDocumentId: string | null;
	linkSection: string | null;
	linkUrl: string | null;
	position: number;
	updatedAt: string;
	published: boolean;
};

async function newStatement(actor: Actor): Promise<AdminPosture> {
	const created = (await run('posture.create', actor, {
		slug: `ops-posture-${randomUUID().slice(0, 8)}`
	})) as AdminPosture;
	statements.push(created.id);
	return created;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

function updateInput(current: AdminPosture, overrides: Record<string, unknown> = {}) {
	return {
		id: current.id,
		expectedUpdatedAt: current.updatedAt,
		slug: current.slug,
		status: 'none',
		linkKind: 'none',
		linkDocumentId: null,
		linkSection: null,
		linkUrl: null,
		position: 0,
		published: false,
		...overrides
	};
}

describe('posture statement operations', () => {
	it('create writes posture.created with the console meta', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));

		expect(created).toMatchObject({ published: false, linkKind: 'none' });
		const [event] = await events('posture.created', created.id);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'posture_statement',
			meta: { slug: created.slug }
		});
	});

	it('update writes posture.updated with the console meta', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));

		const updated = (await run(
			'posture.update',
			inConsole(id),
			updateInput(created, {
				status: 'on_request',
				linkKind: 'url',
				linkUrl: 'https://example.com/pentest',
				position: 4
			})
		)) as AdminPosture;

		expect(updated).toMatchObject({
			status: 'on_request',
			linkKind: 'url',
			linkUrl: 'https://example.com/pentest',
			position: 4
		});
		const [event] = await events('posture.updated', created.id);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'posture_statement',
			meta: {
				slug: created.slug,
				status: 'on_request',
				linkKind: 'url',
				linkDocumentId: null,
				linkSection: null,
				linkUrl: 'https://example.com/pentest',
				position: 4,
				published: false
			}
		});
	});

	it('a link section is stored when the kind names it', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));
		expect(
			await run(
				'posture.update',
				inConsole(id),
				updateInput(created, { linkKind: 'section', linkSection: 'documents' })
			)
		).toMatchObject({ linkKind: 'section', linkSection: 'documents' });
	});

	it('linkKind url with http:// is invalid on linkUrl', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));
		expect(
			await caught(
				run(
					'posture.update',
					inConsole(id),
					updateInput(created, { linkKind: 'url', linkUrl: 'http://example.com' })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'linkUrl' });
	});

	it('linkKind document with linkUrl set is invalid', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));
		expect(
			await caught(
				run(
					'posture.update',
					inConsole(id),
					updateInput(created, {
						linkKind: 'document',
						linkDocumentId: randomUUID(),
						linkUrl: 'https://example.com'
					})
				)
			)
		).toMatchObject({ code: 'invalid', field: 'linkUrl' });
		expect(await events('posture.updated', created.id)).toHaveLength(0);
	});

	it('a kind without its target is invalid on the target', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));
		expect(
			await caught(
				run('posture.update', inConsole(id), updateInput(created, { linkKind: 'document' }))
			)
		).toMatchObject({ code: 'invalid', field: 'linkDocumentId' });
		expect(
			await caught(
				run('posture.update', inConsole(id), updateInput(created, { linkKind: 'section' }))
			)
		).toMatchObject({ code: 'invalid', field: 'linkSection' });
	});

	it('stale expectedUpdatedAt is a conflict and writes nothing', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));
		await run('posture.update', inConsole(id), updateInput(created, { position: 1 }));

		expect(
			await caught(run('posture.update', inConsole(id), updateInput(created, { position: 9 })))
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('posture.updated', created.id)).toHaveLength(1);
		const current = (await run('posture.get', inConsole(id), { id: created.id })) as AdminPosture;
		expect(current.position).toBe(1);
	});

	// The console marks the field that named the missing row, not the form.
	it('a link document that does not exist is invalid on linkDocumentId', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));

		expect(
			await caught(
				run(
					'posture.update',
					inConsole(id),
					updateInput(created, { linkKind: 'document', linkDocumentId: randomUUID() })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'linkDocumentId' });
	});

	it('taken slug is a conflict on slug', async () => {
		const id = await person();
		const first = await newStatement(inConsole(id));
		const second = await newStatement(inConsole(id));

		expect(
			await caught(run('posture.update', inConsole(id), updateInput(second, { slug: first.slug })))
		).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	// A change that waits, sent with a version the agent read before somebody
	// else's edit, is a conflict at once: queued, it would take a pending slot
	// and fail only when the person confirms it (`pinUpdatedAt`).
	it('a stale publish through an agent is a conflict, and nothing waits', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newStatement(agent);
		expect(
			await caught(
				run(
					'posture.update',
					agent,
					updateInput(created, { published: true, expectedUpdatedAt: '2999-01-01T00:00:00.000Z' })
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

	it('publishing through an agent needs confirmation; with other changes it is invalid on published', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newStatement(agent);

		expect(
			await caught(run('posture.update', agent, updateInput(created, { published: true })))
		).toMatchObject({ code: 'confirmation_required', pendingActionId: expect.any(String) });
		expect(
			await caught(
				run('posture.update', agent, updateInput(created, { published: true, position: 9 }))
			)
		).toMatchObject({ code: 'invalid', field: 'published' });

		const current = (await run('posture.get', agent, { id: created.id })) as AdminPosture;
		expect(current.published).toBe(false);
		const waiting = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.grantId, agent.via.grantId));
		expect(waiting).toHaveLength(1);
	});

	it('set_translations refuses a half-filled locale and one that is not enabled', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));

		expect(
			await caught(
				run('posture.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { en: { label: 'Pentest' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'statement', locale: 'en' });

		const result = (await run('posture.set_translations', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: {
				en: { label: '  ', statement: '' },
				de: { label: 'Pentest', statement: 'Jährlich durch Dritte' }
			}
		})) as {
			translations: { locale: string; label: string; statement: string }[];
			updatedAt: string;
		};
		expect(result.translations).toEqual([
			{ locale: 'de', label: 'Pentest', statement: 'Jährlich durch Dritte' }
		]);
		const [event] = await events('posture.translation.updated', created.id);
		expect(event).toMatchObject({ meta: { locales: ['de'] } });

		expect(
			await caught(
				run('posture.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: result.updatedAt,
					translations: { fr: { label: 'Test', statement: 'Annuel' } }
				})
			)
		).toMatchObject({ code: 'invalid', locale: 'fr' });
	});

	it('delete writes posture.deleted; a published one needs an agent to confirm', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const published = await newStatement(inConsole(id));
		await run('posture.update', inConsole(id), updateInput(published, { published: true }));

		const refusal = (await caught(run('posture.delete', agent, { id: published.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal.code).toBe('confirmation_required');
		expect(await run('posture.get', agent, { id: published.id })).toMatchObject({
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
		const [deleted] = await events('posture.deleted', published.id);
		expect(deleted).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { confirmedVia: 'console' }
		});

		const draft = await newStatement(inConsole(id));
		expect(await run('posture.delete', inConsole(id), { id: draft.id })).toEqual({ deleted: true });
		expect(await events('posture.deleted', draft.id)).toHaveLength(1);
		expect(await caught(run('posture.delete', inConsole(id), { id: draft.id }))).toMatchObject({
			code: 'not_found'
		});
		expect(await events('posture.deleted', draft.id)).toHaveLength(1);
	});

	it('a pending delete fails as stale once the statement changed, and deletes nothing', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newStatement(inConsole(id));
		const published = (await run(
			'posture.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminPosture;
		const junk = `tmp-test-${randomUUID().slice(0, 8)}`;
		const renamed = (await run(
			'posture.update',
			agent,
			updateInput(published, { published: true, slug: junk })
		)) as AdminPosture;

		// A version the agent sends must be the current one: a made-up one is a
		// conflict, not a request. Sent none, the server's own read is pinned.
		expect(
			await caught(
				run('posture.delete', agent, {
					id: created.id,
					expectedUpdatedAt: '2999-01-01T00:00:00.000Z'
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		const refusal = (await caught(run('posture.delete', agent, { id: created.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [waiting] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(waiting).toMatchObject({
			description: `Delete the published posture statement ${junk}`,
			input: { id: created.id, expectedUpdatedAt: renamed.updatedAt }
		});

		await run(
			'posture.update',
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
		expect(await run('posture.get', agent, { id: created.id })).toMatchObject({
			slug: created.slug,
			published: true
		});
		expect(await events('posture.deleted', created.id)).toHaveLength(0);
	});

	// What Postgres would refuse, or store without limit, is refused before it
	// is asked (see controls.update).
	it('a position and a link address beyond their bounds are invalid', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));
		const refused = async (overrides: Record<string, unknown>) =>
			caught(run('posture.update', inConsole(id), updateInput(created, overrides)));

		expect(await refused({ position: 3_000_000_000 })).toMatchObject({
			code: 'invalid',
			field: 'position'
		});
		expect(
			await refused({ linkKind: 'url', linkUrl: `https://example.com/${'x'.repeat(2_000)}` })
		).toMatchObject({ code: 'invalid', field: 'linkUrl' });
	});

	// The portal shows the first six published statements in order
	// (`listPublicPostureStatements`), so past six an order change decides which
	// ones visitors see, as the published flag does.
	it('reordering a published statement while more than six are published waits for confirmation', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const published: AdminPosture[] = [];
		for (let index = 0; index < 7; index += 1) {
			const created = await newStatement(inConsole(id));
			published.push(
				(await run(
					'posture.update',
					inConsole(id),
					updateInput(created, { published: true })
				)) as AdminPosture
			);
		}
		const moved = published[6]!;

		try {
			const refusal = (await caught(
				run('posture.update', agent, updateInput(moved, { published: true, position: -5 }))
			)) as { code: string; pendingActionId: string };
			expect(refusal).toMatchObject({ code: 'confirmation_required' });
			const [waiting] = await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(waiting!.description).toBe(
				`Move the published posture statement ${moved.slug} to position -5; more than 6 are published, so this can change which 6 the portal shows`
			);
			expect(await run('posture.get', agent, { id: moved.id })).toMatchObject({ position: 0 });

			// What the person confirms is the move and nothing beside it.
			expect(
				await caught(
					run(
						'posture.update',
						agent,
						updateInput(moved, { published: true, position: -5, status: 'current' })
					)
				)
			).toMatchObject({ code: 'invalid', field: 'position' });

			// A change that orders nothing still needs nobody.
			const edited = (await run(
				'posture.update',
				agent,
				updateInput(moved, { published: true, status: 'current' })
			)) as AdminPosture;
			expect(edited.status).toBe('current');

			// The edit moved the version, so the move asked for before it is stale.
			expect(
				await confirmPendingAction(db, { id: waiting!.id, staffId: id, via: 'console' })
			).toMatchObject({ outcome: 'failed', error: { code: 'conflict' } });

			const again = (await caught(
				run(
					'posture.update',
					agent,
					updateInput(edited, { published: true, status: 'current', position: -5 })
				)
			)) as { pendingActionId: string };
			expect(
				await confirmPendingAction(db, { id: again.pendingActionId, staffId: id, via: 'console' })
			).toMatchObject({ outcome: 'confirmed' });
			expect(await run('posture.get', agent, { id: moved.id })).toMatchObject({ position: -5 });
		} finally {
			// The count is the table's: left published, these would put every later
			// reorder in this database past the limit.
			await db
				.update(schema.postureStatement)
				.set({ published: false })
				.where(
					inArray(
						schema.postureStatement.id,
						published.map((row) => row.id)
					)
				);
		}
	});
});

// The console names things, it does not slug them (12 Dec 2026): a posture
// statement is created from its label, and every sentence about it quotes it.
describe('a posture statement is named by its label', () => {
	const label = () => `Data stays in the EU ${randomUUID().slice(0, 8)}`;

	it('a create with a label and no slug makes the slug from the default-locale label', async () => {
		const id = await person();
		const name = label();
		const created = (await run('posture.create', inConsole(id), {
			translations: {
				de: { label: name, statement: 'Immer.' },
				en: { label: `${name} (en)`, statement: 'Always.' }
			}
		})) as AdminPosture & { translations: { locale: string; label: string }[] };
		statements.push(created.id);

		expect(created.slug).toBe(name.toLowerCase().replace(/ /g, '-'));
		expect(created.translations).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ locale: 'de', label: name }),
				expect.objectContaining({ locale: 'en', label: `${name} (en)` })
			])
		);
		const [event] = await events('posture.created', created.id);
		expect(event?.meta).toMatchObject({ slug: created.slug, name });
	});

	it('a second statement with the same label gets the next free slug', async () => {
		const id = await person();
		const name = label();
		const input = { translations: { de: { label: name, statement: 'Immer.' } } };
		const first = (await run('posture.create', inConsole(id), input)) as AdminPosture;
		const second = (await run('posture.create', inConsole(id), input)) as AdminPosture;
		statements.push(first.id, second.id);

		expect(second.slug).toBe(`${first.slug}-2`);
	});

	it('a create with neither a slug nor a label is invalid on slug', async () => {
		const id = await person();
		expect(await caught(run('posture.create', inConsole(id), {}))).toMatchObject({
			code: 'invalid',
			field: 'slug'
		});
	});

	it('the sentence a person confirms quotes the label, not the slug', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const name = label();
		const created = (await run('posture.create', agent, {
			translations: {
				de: { label: `${name} (de)`, statement: 'Immer.' },
				en: { label: name, statement: 'Always.' }
			}
		})) as AdminPosture;
		statements.push(created.id);

		const refusal = (await caught(
			run('posture.update', agent, updateInput(created, { published: true }))
		)) as { pendingActionId: string };
		const { db, schema } = await modules();
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		// The caller's locale is `en` (see `run`).
		expect(pending?.description).toBe(`Publish the posture statement “${name}”`);
	});

	it('the delete event names the statement as it read', async () => {
		const id = await person();
		const name = label();
		const created = (await run('posture.create', inConsole(id), {
			translations: { de: { label: name, statement: 'Immer.' } }
		})) as AdminPosture;
		statements.push(created.id);

		await run('posture.delete', inConsole(id), { id: created.id });
		const [event] = await events('posture.deleted', created.id);
		expect(event?.meta).toEqual({ name });
	});
});
