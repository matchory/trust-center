import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The subprocessor operations (operations spec §Operations): the console's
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-subprocessors-'))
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
const subprocessors: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	if (subprocessors.length > 0) {
		await db.delete(schema.subprocessor).where(inArray(schema.subprocessor.id, subprocessors));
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

type AdminSubprocessor = {
	id: string;
	slug: string;
	name: string;
	legalEntity: string;
	country: string;
	region: string;
	hostingProvider: string | null;
	dpaUrl: string | null;
	startedAt: string | null;
	endedAt: string | null;
	updatedAt: string;
	published: boolean;
};

async function newSubprocessor(actor: Actor): Promise<AdminSubprocessor> {
	const created = (await run('subprocessors.create', actor, {
		slug: `ops-sub-${randomUUID().slice(0, 8)}`,
		name: 'Hetzner',
		legalEntity: 'Hetzner Online GmbH',
		country: 'DE',
		region: 'Falkenstein'
	})) as AdminSubprocessor;
	subprocessors.push(created.id);
	return created;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

function updateInput(current: AdminSubprocessor, overrides: Record<string, unknown> = {}) {
	return {
		id: current.id,
		expectedUpdatedAt: current.updatedAt,
		slug: current.slug,
		name: current.name,
		legalEntity: current.legalEntity,
		country: current.country,
		region: current.region,
		position: 0,
		published: false,
		hostingProvider: null,
		dpaUrl: null,
		startedAt: null,
		endedAt: null,
		...overrides
	};
}

describe('subprocessor operations', () => {
	it('create writes subprocessor.created with the console meta', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));

		expect(created).toMatchObject({ country: 'DE', hostingProvider: null, published: false });
		const [event] = await events('subprocessor.created', created.id);
		expect(event).toMatchObject({
			actorId: id,
			meta: { slug: created.slug, name: 'Hetzner', country: 'DE' }
		});
	});

	it('a lower-case country is invalid on country', async () => {
		const id = await person();
		expect(
			await caught(
				run('subprocessors.create', inConsole(id), {
					slug: `ops-sub-${randomUUID().slice(0, 8)}`,
					name: 'Hetzner',
					legalEntity: 'Hetzner Online GmbH',
					country: 'de',
					region: 'Falkenstein'
				})
			)
		).toMatchObject({ code: 'invalid', field: 'country' });
	});

	it('update writes subprocessor.updated with the console meta', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));

		const updated = (await run(
			'subprocessors.update',
			inConsole(id),
			updateInput(created, { position: 4, hostingProvider: 'AWS', endedAt: '2027-03-01' })
		)) as { position: number; hostingProvider: string | null; endedAt: string | null };

		expect(updated).toMatchObject({ position: 4, hostingProvider: 'AWS', endedAt: '2027-03-01' });
		const [event] = await events('subprocessor.updated', created.id);
		expect(event).toMatchObject({
			actorId: id,
			meta: {
				slug: created.slug,
				name: 'Hetzner',
				legalEntity: 'Hetzner Online GmbH',
				country: 'DE',
				region: 'Falkenstein',
				position: 4,
				published: false,
				hostingProvider: 'AWS',
				dpaUrl: null,
				startedAt: null,
				endedAt: '2027-03-01T00:00:00.000Z'
			}
		});
	});

	// The portal renders it as an href, and an agent may edit it on a
	// published row without confirmation.
	it('a dpaUrl that is not http or https is invalid on dpaUrl', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		for (const dpaUrl of ['javascript:alert(1)', 'data:text/html,x', 'not a url']) {
			expect(
				await caught(run('subprocessors.update', inConsole(id), updateInput(created, { dpaUrl })))
			).toMatchObject({ code: 'invalid', field: 'dpaUrl' });
		}
		const updated = (await run(
			'subprocessors.update',
			inConsole(id),
			updateInput(created, { dpaUrl: 'https://hetzner.example/dpa.pdf' })
		)) as { dpaUrl: string | null };
		expect(updated.dpaUrl).toBe('https://hetzner.example/dpa.pdf');
	});

	it('stale expectedUpdatedAt is a conflict and writes nothing', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		await run('subprocessors.update', inConsole(id), updateInput(created, { position: 1 }));

		expect(
			await caught(
				run('subprocessors.update', inConsole(id), updateInput(created, { position: 9 }))
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('subprocessor.updated', created.id)).toHaveLength(1);
		const current = (await run('subprocessors.get', inConsole(id), { id: created.id })) as {
			position: number;
		};
		expect(current.position).toBe(1);
	});

	it('taken slug is a conflict on slug', async () => {
		const id = await person();
		const first = await newSubprocessor(inConsole(id));
		const second = await newSubprocessor(inConsole(id));

		expect(
			await caught(
				run('subprocessors.update', inConsole(id), updateInput(second, { slug: first.slug }))
			)
		).toMatchObject({ code: 'conflict', field: 'slug' });
	});

	// A change that waits, sent with a version the agent read before somebody
	// else's edit, is a conflict at once: queued, it would take a pending slot
	// and fail only when the person confirms it (`pinUpdatedAt`).
	it('a stale publish through an agent is a conflict, and nothing waits', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newSubprocessor(agent);
		expect(
			await caught(
				run(
					'subprocessors.update',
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
		const created = await newSubprocessor(agent);

		expect(
			await caught(run('subprocessors.update', agent, updateInput(created, { published: true })))
		).toMatchObject({ code: 'confirmation_required', pendingActionId: expect.any(String) });
		expect(
			await caught(
				run('subprocessors.update', agent, updateInput(created, { published: true, position: 9 }))
			)
		).toMatchObject({ code: 'invalid', field: 'published' });

		const current = (await run('subprocessors.get', agent, {
			id: created.id
		})) as AdminSubprocessor;
		expect(current.published).toBe(false);
		const waiting = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.grantId, agent.via.grantId));
		expect(waiting).toHaveLength(1);
	});

	it('an end date on a published subprocessor waits for confirmation', async () => {
		const { db, schema } = await modules();
		const { confirmPendingAction } = await import('../../src/lib/server/ops/pending');
		const id = await person();
		const agent = await agentOf(id);
		const created = await newSubprocessor(inConsole(id));
		const published = (await run(
			'subprocessors.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminSubprocessor;

		const refusal = (await caught(
			run(
				'subprocessors.update',
				agent,
				updateInput(published, { published: true, endedAt: '2026-01-31' })
			)
		)) as { code: string; pendingActionId: string };

		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [waiting] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(waiting!.description).toBe(
			`End the published subprocessor “Hetzner” on 2026-01-31: from that day the portal lists it under former subprocessors`
		);
		expect(await run('subprocessors.get', agent, { id: created.id })).toMatchObject({
			endedAt: null,
			updatedAt: published.updatedAt
		});

		expect(
			await confirmPendingAction(db, { id: waiting!.id, staffId: id, via: 'console' })
		).toEqual({ outcome: 'confirmed' });
		const ended = (await run('subprocessors.get', agent, {
			id: created.id
		})) as AdminSubprocessor;
		expect(ended).toMatchObject({ endedAt: '2026-01-31', published: true });

		// A changed date is the same decision.
		const moved = (await caught(
			run(
				'subprocessors.update',
				agent,
				updateInput(ended, { published: true, endedAt: '2027-06-30' })
			)
		)) as { code: string; pendingActionId: string };
		expect(moved).toMatchObject({ code: 'confirmation_required' });

		// And back: clearing it is too.
		const cleared = (await caught(
			run('subprocessors.update', agent, updateInput(ended, { published: true, endedAt: null }))
		)) as { code: string; pendingActionId: string };
		expect(cleared).toMatchObject({ code: 'confirmation_required' });
		const [clearing] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, cleared.pendingActionId));
		expect(clearing!.description).toBe(
			`Remove the end date of the published subprocessor “Hetzner”: the portal lists it under current subprocessors, with no end date`
		);
		expect(await run('subprocessors.get', agent, { id: created.id })).toMatchObject({
			endedAt: '2026-01-31'
		});
	});

	it('an end date change that also changes anything else on a published subprocessor is refused', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newSubprocessor(inConsole(id));
		const published = (await run(
			'subprocessors.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminSubprocessor;

		expect(
			await caught(
				run(
					'subprocessors.update',
					agent,
					updateInput(published, { published: true, endedAt: '2026-01-31', position: 9 })
				)
			)
		).toMatchObject({ code: 'invalid', field: 'endedAt' });
		expect(
			await db
				.select()
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.grantId, agent.via.grantId))
		).toEqual([]);
	});

	it('an unpublished subprocessor takes an end date through an agent with nobody asked', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newSubprocessor(agent);

		expect(
			await run('subprocessors.update', agent, updateInput(created, { endedAt: '2026-01-31' }))
		).toMatchObject({ endedAt: '2026-01-31', published: false });
	});

	it('set_translations refuses a half-filled locale and one that is not enabled', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));

		expect(
			await caught(
				run('subprocessors.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: created.updatedAt,
					translations: { en: { purpose: 'Hosting' } }
				})
			)
		).toMatchObject({ code: 'invalid', field: 'dataCategories', locale: 'en' });

		const result = (await run('subprocessors.set_translations', inConsole(id), {
			id: created.id,
			expectedUpdatedAt: created.updatedAt,
			translations: {
				en: { purpose: '  ', dataCategories: '' },
				de: { purpose: 'Hosting', dataCategories: 'Nutzungsdaten' }
			}
		})) as {
			translations: { locale: string; purpose: string; dataCategories: string }[];
			updatedAt: string;
		};
		expect(result.translations).toEqual([
			{ locale: 'de', purpose: 'Hosting', dataCategories: 'Nutzungsdaten' }
		]);
		const [event] = await events('subprocessor.translation.updated', created.id);
		expect(event).toMatchObject({ meta: { name: 'Hetzner', locales: ['de'] } });

		expect(
			await caught(
				run('subprocessors.set_translations', inConsole(id), {
					id: created.id,
					expectedUpdatedAt: result.updatedAt,
					translations: { fr: { purpose: 'Hébergement', dataCategories: 'Données' } }
				})
			)
		).toMatchObject({ code: 'invalid', locale: 'fr' });
	});

	it('deleting a published subprocessor through an agent needs confirmation', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const created = await newSubprocessor(inConsole(id));
		await run('subprocessors.update', inConsole(id), updateInput(created, { published: true }));

		const refusal = (await caught(run('subprocessors.delete', agent, { id: created.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal.code).toBe('confirmation_required');
		expect(await run('subprocessors.get', agent, { id: created.id })).toMatchObject({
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
		const [deleted] = await events('subprocessor.deleted', created.id);
		expect(deleted).toMatchObject({
			actorId: id,
			actorGrantId: agent.via.grantId,
			meta: { name: 'Hetzner', confirmedVia: 'console' }
		});
	});

	it('a pending delete fails as stale once the subprocessor changed, and deletes nothing', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const created = await newSubprocessor(inConsole(id));
		const published = (await run(
			'subprocessors.update',
			inConsole(id),
			updateInput(created, { published: true })
		)) as AdminSubprocessor;
		const junk = `tmp-test-${randomUUID().slice(0, 8)}`;
		const renamed = (await run(
			'subprocessors.update',
			agent,
			updateInput(published, { published: true, name: junk })
		)) as AdminSubprocessor;

		// A version the agent sends must be the current one: a made-up one is a
		// conflict, not a request. Sent none, the server's own read is pinned.
		expect(
			await caught(
				run('subprocessors.delete', agent, {
					id: created.id,
					expectedUpdatedAt: '2999-01-01T00:00:00.000Z'
				})
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		const refusal = (await caught(run('subprocessors.delete', agent, { id: created.id }))) as {
			code: string;
			pendingActionId: string;
		};
		expect(refusal).toMatchObject({ code: 'confirmation_required' });
		const [waiting] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(waiting).toMatchObject({
			description: `Delete the published subprocessor “${junk}”`,
			input: { id: created.id, expectedUpdatedAt: renamed.updatedAt }
		});

		await run(
			'subprocessors.update',
			agent,
			updateInput(renamed, { published: true, name: created.name })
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
		expect(await run('subprocessors.get', agent, { id: created.id })).toMatchObject({
			slug: created.slug,
			published: true
		});
		expect(await events('subprocessor.deleted', created.id)).toHaveLength(0);
	});

	// What Postgres would refuse, or store without limit, is refused before it
	// is asked (see controls.update).
	it('names, a position and a DPA address beyond their bounds are invalid', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		const refused = async (overrides: Record<string, unknown>) =>
			caught(run('subprocessors.update', inConsole(id), updateInput(created, overrides)));

		for (const field of ['name', 'legalEntity', 'region', 'hostingProvider']) {
			expect(await refused({ [field]: 'x'.repeat(201) })).toMatchObject({ code: 'invalid', field });
		}
		expect(await refused({ dpaUrl: `https://example.com/${'x'.repeat(2_000)}` })).toMatchObject({
			code: 'invalid',
			field: 'dpaUrl'
		});
		expect(await refused({ position: 3_000_000_000 })).toMatchObject({
			code: 'invalid',
			field: 'position'
		});
		expect(
			await caught(
				run('subprocessors.create', inConsole(id), {
					slug: `ops-sub-${randomUUID().slice(0, 8)}`,
					name: 'x'.repeat(201),
					legalEntity: 'Hetzner Online GmbH',
					country: 'DE',
					region: 'Falkenstein'
				})
			)
		).toMatchObject({ code: 'invalid', field: 'name' });
	});
});

// The console names things, it does not slug them (12 Dec 2026): a
// subprocessor is created from its name, and every sentence about it quotes
// the name.
describe('a subprocessor is named by its name', () => {
	const unique = () => `Hetzner Cloud ${randomUUID().slice(0, 8)}`;
	const create = (actor: Actor, name: string, extra: Record<string, unknown> = {}) =>
		run('subprocessors.create', actor, {
			name,
			legalEntity: 'Hetzner Online GmbH',
			country: 'DE',
			region: 'Falkenstein',
			...extra
		}) as Promise<AdminSubprocessor>;

	it('a create with no slug makes the slug from the name, and takes its translations', async () => {
		const id = await person();
		const name = unique();
		const created = (await create(inConsole(id), name, {
			translations: { de: { purpose: 'Hosting', dataCategories: 'Nutzungsdaten' } }
		})) as AdminSubprocessor & { translations: unknown[] };
		subprocessors.push(created.id);

		expect(created.slug).toBe(name.toLowerCase().replace(/ /g, '-'));
		expect(created.translations).toEqual([
			{ locale: 'de', purpose: 'Hosting', dataCategories: 'Nutzungsdaten' }
		]);
		const [event] = await events('subprocessor.created', created.id);
		expect(event?.meta).toEqual({ slug: created.slug, name, country: 'DE' });
	});

	it('a half-filled translation on create is invalid and creates nothing', async () => {
		const { db, schema } = await modules();
		const id = await person();
		const name = unique();
		expect(
			await caught(create(inConsole(id), name, { translations: { de: { purpose: 'Hosting' } } }))
		).toMatchObject({ code: 'invalid', locale: 'de' });
		expect(
			await db
				.select({ id: schema.subprocessor.id })
				.from(schema.subprocessor)
				.where(eq(schema.subprocessor.name, name))
		).toEqual([]);
	});

	it('a second subprocessor with the same name gets the next free slug', async () => {
		const id = await person();
		const name = unique();
		const first = await create(inConsole(id), name);
		const second = await create(inConsole(id), name);
		subprocessors.push(first.id, second.id);

		expect(second.slug).toBe(`${first.slug}-2`);
	});

	it('the sentence a person confirms quotes the name, not the slug', async () => {
		const id = await person();
		const agent = await agentOf(id);
		const name = unique();
		const created = await create(agent, name);
		subprocessors.push(created.id);

		const refusal = (await caught(
			run('subprocessors.update', agent, updateInput(created, { published: true }))
		)) as { pendingActionId: string };
		const { db, schema } = await modules();
		const [pending] = await db
			.select({ description: schema.pendingAction.description })
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, refusal.pendingActionId));
		expect(pending?.description).toBe(`Publish the subprocessor “${name}”`);
	});

	it('the delete event names the subprocessor as it read', async () => {
		const id = await person();
		const name = unique();
		const created = await create(inConsole(id), name);
		subprocessors.push(created.id);

		await run('subprocessors.delete', inConsole(id), { id: created.id });
		const [event] = await events('subprocessor.deleted', created.id);
		expect(event?.meta).toEqual({ name });
	});
});
