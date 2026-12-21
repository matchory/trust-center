import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { readFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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

// The home page has six places, counted over the whole table: a statement
// this file left published would take one from every later test. Withdrawn
// here directly, as setup, not through an operation that would record it.
afterEach(async () => {
	const { db, schema } = await modules();
	if (statements.length > 0) {
		await db
			.update(schema.postureStatement)
			.set({ published: false })
			.where(inArray(schema.postureStatement.id, statements));
	}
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
				// No longer an input (posture.reorder's): stripped, and ignored.
				position: 99
			})
		)) as AdminPosture;

		expect(updated).toMatchObject({
			status: 'on_request',
			linkKind: 'url',
			linkUrl: 'https://example.com/pentest',
			position: created.position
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
				published: false
			}
		});
		expect(event!.meta).not.toHaveProperty('position');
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
		await run('posture.update', inConsole(id), updateInput(created, { status: 'current' }));

		expect(
			await caught(
				run('posture.update', inConsole(id), updateInput(created, { status: 'on_request' }))
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('posture.updated', created.id)).toHaveLength(1);
		const current = (await run('posture.get', inConsole(id), { id: created.id })) as AdminPosture;
		expect(current.status).toBe('current');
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
				run('posture.update', agent, updateInput(created, { published: true, status: 'current' }))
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
	it('a link address beyond its bound is invalid', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));
		const refused = async (overrides: Record<string, unknown>) =>
			caught(run('posture.update', inConsole(id), updateInput(created, overrides)));

		expect(
			await refused({ linkKind: 'url', linkUrl: `https://example.com/${'x'.repeat(2_000)}` })
		).toMatchObject({ code: 'invalid', field: 'linkUrl' });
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
		expect(pending?.description).toBe(
			`Publish the posture statement “${name}”, shown on the home page after the others`
		);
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

// Published means shown (console editor spec, "Posture statements: published
// means shown"): the home page has six places, `posture.reorder` decides what
// it shows and in which order, and a publish never takes a seventh place.
describe('the home page shows six statements, and posture.reorder arranges them', () => {
	async function published(actor: Actor, count: number): Promise<AdminPosture[]> {
		const rows: AdminPosture[] = [];
		for (let index = 0; index < count; index += 1) {
			const created = await newStatement(inConsole((actor as { staffId: string }).staffId));
			rows.push(
				(await run(
					'posture.update',
					inConsole((actor as { staffId: string }).staffId),
					updateInput(created, { published: true })
				)) as AdminPosture
			);
		}
		return rows;
	}

	/** Every statement in the table, as a reorder must name them: the two sections as they stand. */
	async function arrangement(actor: Actor) {
		const all = (await run('posture.list', actor, {})) as AdminPosture[];
		return {
			all,
			shown: all.filter((row) => row.published).map((row) => row.id),
			hidden: all.filter((row) => !row.published).map((row) => row.id)
		};
	}

	it('a publish joins the home page last, and a seventh is refused with nothing written', async () => {
		const id = await person();
		const before = await arrangement(inConsole(id));
		const room = 6 - before.shown.length;
		const six = await published(inConsole(id), room);
		const all = await arrangement(inConsole(id));
		expect(all.shown).toHaveLength(6);
		// Each publish appended: the home page reads in the order they were published.
		expect(all.shown.slice(before.shown.length)).toEqual(six.map((row) => row.id));

		const seventh = await newStatement(inConsole(id));
		expect(
			await caught(run('posture.update', inConsole(id), updateInput(seventh, { published: true })))
		).toMatchObject({ code: 'precondition', field: 'published' });
		expect(await run('posture.get', inConsole(id), { id: seventh.id })).toMatchObject({
			published: false,
			updatedAt: seventh.updatedAt
		});
		expect(await events('posture.published', seventh.id)).toHaveLength(0);

		// An agent's seventh is refused at once, not queued for a person to
		// confirm a publish that cannot apply.
		const agent = await agentOf(id);
		const { db, schema } = await modules();
		expect(
			await caught(run('posture.update', agent, updateInput(seventh, { published: true })))
		).toMatchObject({ code: 'precondition', field: 'published' });
		expect(
			await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.grantId, agent.via.grantId))
		).toEqual([]);

		// Editing a statement already shown is no seventh place.
		const edited = (await run(
			'posture.update',
			inConsole(id),
			updateInput(six[0]!, { published: true, status: 'current' })
		)) as AdminPosture;
		expect(edited.status).toBe('current');
	});

	it('a reorder publishes, withdraws and orders in one call; only flipped rows get a new version', async () => {
		const id = await person();
		const [a, b] = await published(inConsole(id), 2);
		const c = await newStatement(inConsole(id));
		const now = await arrangement(inConsole(id));
		const versions = new Map(now.all.map((row) => [row.id, row.updatedAt]));

		// c onto the home page, first; a off it; b stays, after c.
		const others = now.shown.filter((row) => row !== a!.id && row !== b!.id);
		const shown = [c.id, ...others, b!.id];
		const hidden = [a!.id, ...now.hidden.filter((row) => row !== c.id)];
		const result = (await run('posture.reorder', inConsole(id), {
			shown,
			hidden
		})) as AdminPosture[];

		expect(result.filter((row) => row.published).map((row) => row.id)).toEqual(shown);
		expect(result.filter((row) => !row.published).map((row) => row.id)).toEqual(hidden);
		expect(result.map((row) => row.id)).toEqual([...shown, ...hidden]);
		for (const row of result) {
			if (row.id === a!.id || row.id === c.id) expect(row.updatedAt).not.toBe(versions.get(row.id));
			else expect(row.updatedAt).toBe(versions.get(row.id));
		}

		const [publishedEvent] = await events('posture.published', c.id);
		expect(publishedEvent?.meta).toMatchObject({ slug: c.slug, published: true });
		const withdrawn = await events('posture.updated', a!.id);
		expect(withdrawn.at(-1)?.meta).toMatchObject({ slug: a!.slug, published: false });

		const { db, schema } = await modules();
		const [listEvent] = await db
			.select()
			.from(schema.auditEvent)
			.where(eq(schema.auditEvent.action, 'posture.reordered'))
			.orderBy(desc(schema.auditEvent.seq))
			.limit(1);
		expect(listEvent).toMatchObject({
			actorId: id,
			subjectType: 'posture_statement',
			subjectId: null,
			meta: { shown, hidden }
		});
	});

	// A withdrawal and the delete of a published statement both change the
	// home page, so both date the statements that stay on it (`home_changed_at`,
	// which the portal's "last updated" reads), and neither moves their version.
	it('a withdrawal and the delete of a shown statement date the home page, not its versions', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const [stays, withdrawn, deleted] = await published(inConsole(id), 3);
		const homeOf = async () => {
			const [row] = await db
				.select({
					at: schema.postureStatement.homeChangedAt,
					updatedAt: schema.postureStatement.updatedAt
				})
				.from(schema.postureStatement)
				.where(eq(schema.postureStatement.id, stays!.id));
			return row!;
		};
		const before = await homeOf();

		await run('posture.update', inConsole(id), updateInput(withdrawn!, { published: false }));
		const afterWithdrawal = await homeOf();
		expect(afterWithdrawal.at).not.toEqual(before.at);
		expect(afterWithdrawal.updatedAt).toEqual(before.updatedAt);

		// Set back, so the delete's own stamp is what the next read sees.
		const longAgo = new Date('2020-01-01T00:00:00Z');
		await db
			.update(schema.postureStatement)
			.set({ homeChangedAt: longAgo })
			.where(eq(schema.postureStatement.id, stays!.id));
		await run('posture.delete', inConsole(id), { id: deleted!.id });
		const afterDelete = await homeOf();
		expect(afterDelete.at!.getTime()).toBeGreaterThan(longAgo.getTime());
		expect(afterDelete.updatedAt).toEqual(before.updatedAt);
	});

	it('refuses a list that is not every statement once, and more than six shown', async () => {
		const id = await person();
		const created = await newStatement(inConsole(id));
		const now = await arrangement(inConsole(id));
		const refused = (input: unknown) => caught(run('posture.reorder', inConsole(id), input));

		const missing = { shown: now.shown, hidden: now.hidden.filter((row) => row !== created.id) };
		expect(await refused(missing)).toMatchObject({ code: 'precondition', field: 'shown' });
		const extra = { shown: now.shown, hidden: [...now.hidden, randomUUID()] };
		expect(await refused(extra)).toMatchObject({ code: 'precondition', field: 'shown' });
		const twice = { shown: [...now.shown, created.id], hidden: now.hidden };
		expect(await refused(twice)).toMatchObject({ code: 'precondition', field: 'shown' });

		const many = [...now.shown, ...now.hidden].slice(0, 7);
		if (many.length === 7) {
			expect(
				await refused({ shown: many, hidden: [...now.shown, ...now.hidden].slice(7) })
			).toMatchObject({ code: 'invalid', field: 'shown' });
		}
		expect(await run('posture.get', inConsole(id), { id: created.id })).toMatchObject({
			published: false,
			updatedAt: created.updatedAt
		});
	});

	// A list that can never apply is refused when the agent sends it, never
	// queued for a person to confirm a sentence about ids nothing names.
	it("an agent's arrangement that is not every statement once is refused at once, and nothing waits", async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const x = await newStatement(inConsole(id));
		const y = await newStatement(inConsole(id));
		const now = await arrangement(inConsole(id));
		const rest = now.hidden.filter((row) => row !== x.id);
		// Each puts x on the home page, a change that would wait, and is wrong.
		for (const wrong of [
			{ shown: [...now.shown, x.id], hidden: rest.filter((row) => row !== y.id) },
			{ shown: [...now.shown, x.id], hidden: [...rest, randomUUID()] },
			{ shown: [...now.shown, x.id], hidden: [...rest, x.id] }
		]) {
			expect(
				await caught(run('posture.reorder', agent, wrong)),
				JSON.stringify(wrong)
			).toMatchObject({ code: 'precondition', field: 'shown' });
		}
		expect(
			await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.grantId, agent.via.grantId))
		).toEqual([]);
	});

	it('an agent orders what is not shown alone; a change to the home page waits, said whole', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const [shownOne] = await published(inConsole(id), 1);
		const x = await newStatement(inConsole(id));
		const y = await newStatement(inConsole(id));
		const now = await arrangement(inConsole(id));

		// Only the hidden ones' order: the agent's to set.
		const swapped = [...now.hidden];
		const [ix, iy] = [swapped.indexOf(x.id), swapped.indexOf(y.id)];
		[swapped[ix], swapped[iy]] = [swapped[iy]!, swapped[ix]!];
		await run('posture.reorder', agent, { shown: now.shown, hidden: swapped });
		expect((await arrangement(agent)).hidden).toEqual(swapped);

		// Putting x on the home page and taking shownOne off waits, described whole.
		const shown = [x.id, ...now.shown.filter((row) => row !== shownOne!.id)];
		const hidden = [shownOne!.id, ...swapped.filter((row) => row !== x.id)];
		const refusal = (await caught(run('posture.reorder', agent, { shown, hidden }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal.code).toBe('confirmation_required');
		const [waiting] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		// Ours have no text, so the sentence names them by slug; what other files
		// left in the table is named as it reads, so only its place is checked.
		const shownSlugs = (await arrangement(agent)).all
			.filter((row) => shown.includes(row.id))
			.sort((a, b) => shown.indexOf(a.id) - shown.indexOf(b.id))
			.map((row) => row.slug);
		expect(waiting!.description).toBe(
			`Show on the home page, in this order: ${shownSlugs.join(', ')}; this publishes ${x.slug}; this withdraws ${shownOne!.slug}; not shown, in this order: ${shownOne!.slug}, ` +
				waiting!.description.split(`not shown, in this order: ${shownOne!.slug}, `)[1]
		);
		expect(waiting!.description.split('; ')).toHaveLength(4);
		expect((await arrangement(agent)).shown).toEqual(now.shown);

		// Reordering only the home page waits too: it is what visitors read.
		if (now.shown.length > 1) {
			const reversed = [...now.shown].reverse();
			expect(
				await caught(run('posture.reorder', agent, { shown: reversed, hidden: swapped }))
			).toMatchObject({ code: 'confirmation_required' });
		}

		expect(
			await confirmPendingAction(db, { id: waiting!.id, staffId: id, via: 'console' })
		).toMatchObject({ outcome: 'confirmed' });
		const after = await arrangement(agent);
		expect(after.shown).toEqual(shown);
		expect(after.hidden).toEqual(hidden);
		const [event] = await events('posture.published', x.id);
		expect(event?.meta).toMatchObject({ confirmedVia: 'console', pendingActionId: waiting!.id });
	});

	it('a pending reorder confirmed after a person rearranged fails as stale; a stale expectedOrder is refused at once', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const x = await newStatement(inConsole(id));
		const now = await arrangement(inConsole(id));

		const shown = [...now.shown, x.id];
		const hidden = now.hidden.filter((row) => row !== x.id);
		const refusal = (await caught(run('posture.reorder', agent, { shown, hidden }))) as {
			pendingActionId: string;
		};

		// The person arranges the list meanwhile: the hidden ones reversed.
		await run('posture.reorder', inConsole(id), {
			shown: now.shown,
			hidden: [...now.hidden].reverse()
		});
		expect(
			await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
		).toMatchObject({ outcome: 'failed', error: { code: 'conflict', field: 'expectedOrder' } });
		expect((await arrangement(agent)).shown).toEqual(now.shown);

		// Sent with the order it read before the person's, the agent is refused now.
		expect(
			await caught(
				run('posture.reorder', agent, {
					shown,
					hidden,
					expectedOrder: { shown: now.shown, hidden: now.hidden }
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		const waiting = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.grantId, agent.via.grantId));
		expect(waiting).toHaveLength(1);
	});
});

// drizzle/0056, replayed in a transaction that is rolled back, against
// temporary copies of the two tables it touches: a temporary table comes
// first on the search path, so the migration's unqualified names reach the
// copies. What other files left in the shared tables cannot change what it
// does, it takes no lock on their rows, and nothing it writes survives.
describe('the migration that made published mean shown', () => {
	it('withdraws those past the sixth by position with an event each, and gives distinct positions', async () => {
		const { db, schema } = await modules();
		const migration = await readFile('drizzle/0056_posture_published_means_shown.sql', 'utf8');
		const rollback = new Error('rollback');
		const seen: { rows: unknown[]; events: unknown[] } = { rows: [], events: [] };

		await expect(
			db.transaction(async (tx) => {
				for (const table of ['posture_statement', 'audit_event']) {
					await tx.execute(
						sql.raw(
							`CREATE TEMPORARY TABLE "${table}" (LIKE "public"."${table}" INCLUDING ALL) ON COMMIT DROP`
						)
					);
				}
				const slugs = ['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a'];
				// Eight published, positions tied in pairs so the slug breaks ties:
				// the home page today shows a…f (position 0, 0, 1, 1, 2, 2), not g, h.
				for (const [index, slug] of slugs.entries()) {
					await tx.insert(schema.postureStatement).values({
						slug: `m-${slug}`,
						published: true,
						position: Math.floor((7 - index) / 2)
					});
				}
				await tx.insert(schema.postureStatement).values({ slug: 'm-z', position: 0 });
				const { auditEvent } = schema;
				const [{ seq: before } = { seq: 0n }] = await tx
					.select({ seq: auditEvent.seq })
					.from(auditEvent)
					.orderBy(desc(auditEvent.seq))
					.limit(1);

				for (const statement of migration.split('--> statement-breakpoint')) {
					await tx.execute(sql.raw(statement));
				}

				seen.rows = await tx
					.select({
						slug: schema.postureStatement.slug,
						published: schema.postureStatement.published,
						position: schema.postureStatement.position
					})
					.from(schema.postureStatement)
					.orderBy(schema.postureStatement.position);
				seen.events = await tx
					.select({
						action: auditEvent.action,
						actorType: auditEvent.actorType,
						subjectType: auditEvent.subjectType,
						meta: auditEvent.meta
					})
					.from(auditEvent)
					.where(gt(auditEvent.seq, before))
					.orderBy(auditEvent.seq);
				throw rollback;
			})
		).rejects.toBe(rollback);

		expect(seen.rows).toEqual([
			...['a', 'b', 'c', 'd', 'e', 'f'].map((slug, position) => ({
				slug: `m-${slug}`,
				published: true,
				position
			})),
			// The rest in the console's old order: position, then slug.
			{ slug: 'm-z', published: false, position: 6 },
			{ slug: 'm-g', published: false, position: 7 },
			{ slug: 'm-h', published: false, position: 8 }
		]);
		expect(seen.events).toHaveLength(2);
		expect(seen.events).toEqual(
			expect.arrayContaining(
				['g', 'h'].map((slug) => ({
					action: 'posture.updated',
					actorType: 'system',
					subjectType: 'posture_statement',
					meta: { slug: `m-${slug}`, published: false, reason: 'home_page_limit' }
				}))
			)
		);
	});
});
