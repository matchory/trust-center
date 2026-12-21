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
		domain: null,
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
			updateInput(created, { region: 'Nürnberg', hostingProvider: 'AWS', endedAt: '2027-03-01' })
		)) as { region: string; hostingProvider: string | null; endedAt: string | null };

		expect(updated).toMatchObject({
			region: 'Nürnberg',
			hostingProvider: 'AWS',
			endedAt: '2027-03-01'
		});
		const [event] = await events('subprocessor.updated', created.id);
		expect(event).toMatchObject({
			actorId: id,
			meta: {
				slug: created.slug,
				name: 'Hetzner',
				legalEntity: 'Hetzner Online GmbH',
				country: 'DE',
				region: 'Nürnberg',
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
		await run('subprocessors.update', inConsole(id), updateInput(created, { region: 'One' }));

		expect(
			await caught(
				run('subprocessors.update', inConsole(id), updateInput(created, { region: 'Two' }))
			)
		).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await events('subprocessor.updated', created.id)).toHaveLength(1);
		const current = (await run('subprocessors.get', inConsole(id), {
			id: created.id
		})) as AdminSubprocessor;
		expect(current.region).toBe('One');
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
				run(
					'subprocessors.update',
					agent,
					updateInput(created, { published: true, region: 'Elsewhere' })
				)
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
					updateInput(published, { published: true, endedAt: '2026-01-31', region: 'Elsewhere' })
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
	it('names and a DPA address beyond their bounds are invalid', async () => {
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
		expect(event?.meta).toEqual({ slug: created.slug, name, country: 'DE', domain: null });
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

describe('subprocessors.reorder', () => {
	type Row = { id: string; slug: string; position: number; updatedAt: string; published: boolean };

	/** Every subprocessor in the order the list shows, other files' leftovers included. */
	async function order(actor: Actor) {
		return ((await run('subprocessors.list', actor, {})) as Row[]).map((row) => row.id);
	}

	/** Three new subprocessors A, B, C, and the whole list as it now reads. */
	async function three(actor: Actor) {
		const created: AdminSubprocessor[] = [];
		for (const name of ['A', 'B', 'C']) {
			const row = (await run('subprocessors.create', actor, {
				slug: `ops-reorder-${randomUUID().slice(0, 8)}`,
				name,
				legalEntity: `${name} GmbH`,
				country: 'DE',
				region: 'EU'
			})) as AdminSubprocessor;
			subprocessors.push(row.id);
			created.push(row);
		}
		return { rows: created, all: await order(actor) };
	}

	/** `all` with the ids in `ids` put at its end in that order, the rest left as they were. */
	const withTail = (all: string[], ids: string[]) => [
		...all.filter((id) => !ids.includes(id)),
		...ids
	];

	async function reorderEvents(ids: string[]) {
		const { db, schema } = await modules();
		const rows = await db
			.select()
			.from(schema.auditEvent)
			.where(eq(schema.auditEvent.action, 'subprocessor.reordered'));
		return rows.filter(
			(row) => JSON.stringify((row.meta as { ids?: string[] } | null)?.ids) === JSON.stringify(ids)
		);
	}

	async function publish(actor: Actor, row: AdminSubprocessor) {
		const current = (await run('subprocessors.get', actor, { id: row.id })) as AdminSubprocessor;
		return run('subprocessors.update', actor, updateInput(current, { published: true }));
	}

	it('update ignores a position it is sent', async () => {
		const id = await person();
		const created = await newSubprocessor(inConsole(id));
		const updated = (await run(
			'subprocessors.update',
			inConsole(id),
			updateInput(created, { position: 9 })
		)) as Row;
		expect(updated.position).toBe((created as unknown as Row).position);
	});

	it('a new subprocessor goes after every other', async () => {
		const id = await person();
		const first = (await newSubprocessor(inConsole(id))) as unknown as Row;
		const second = (await newSubprocessor(inConsole(id))) as unknown as Row;
		expect(second.position).toBe(first.position + 1);
		const all = await order(inConsole(id));
		expect(all.at(-1)).toBe(second.id);
	});

	it('reorder writes the order and leaves every version alone', async () => {
		const id = await person();
		const { rows, all } = await three(inConsole(id));
		const [a, b, c] = rows;
		const before = (await run('subprocessors.list', inConsole(id), {})) as Row[];
		const ids = withTail(all, [c!.id, a!.id, b!.id]);

		const result = (await run('subprocessors.reorder', inConsole(id), { ids })) as Row[];

		expect(result.map((row) => row.id)).toEqual(ids);
		expect(result.map((row) => row.position)).toEqual(ids.map((_, index) => index));
		const after = (await run('subprocessors.list', inConsole(id), {})) as Row[];
		const version = (list: Row[]) => Object.fromEntries(list.map((row) => [row.id, row.updatedAt]));
		expect(version(after)).toEqual(version(before));
		const [event] = await reorderEvents(ids);
		expect(event).toMatchObject({
			actorId: id,
			subjectType: 'subprocessor',
			subjectId: null,
			meta: { ids }
		});
	});

	it('reorder refuses a list that is not exactly every subprocessor', async () => {
		const id = await person();
		const { rows, all } = await three(inConsole(id));
		const [a, b] = rows.map((row) => row.id);
		const before = await order(inConsole(id));

		for (const ids of [all.filter((other) => other !== b), [...all, randomUUID()], [...all, a!]]) {
			expect(
				await caught(run('subprocessors.reorder', inConsole(id), { ids })),
				JSON.stringify(ids)
			).toMatchObject({ code: 'precondition', field: 'ids' });
			expect(await reorderEvents(ids)).toEqual([]);
		}
		expect(await order(inConsole(id))).toEqual(before);
	});

	it('an agent reorder is allowed, and waits when subprocessors are under review and a published one moves', async () => {
		const { db, schema } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		const { rows, all } = await three(inConsole(id));
		const [a, b, c] = rows;

		// Review off: the agent reorders at once.
		const first = withTail(all, [b!.id, a!.id, c!.id]);
		await run('subprocessors.reorder', agent, { ids: first });
		expect(await reorderEvents(first)).toHaveLength(1);

		await publish(inConsole(id), a!);
		await setReviewedTypes(db, ['subprocessors']);
		try {
			const ids = withTail(first, [c!.id, b!.id, a!.id]);
			const refusal = (await caught(run('subprocessors.reorder', agent, { ids }))) as {
				code: string;
				pendingActionId: string;
			};
			expect(refusal).toMatchObject({ code: 'confirmation_required' });
			const [waiting] = await db
				.select({ description: schema.pendingAction.description })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(waiting!.description).toMatch(
				/^Reorder the subprocessors: .*\u201cC\u201d, \u201cB\u201d, \u201cA\u201d$/
			);
			expect(await reorderEvents(ids)).toEqual([]);
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	/** A, B, C at the end of the list with A published, and subprocessors under review. */
	async function reviewed(id: string) {
		const { db } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const { rows } = await three(inConsole(id));
		await publish(inConsole(id), rows[0]!);
		const [a, b, c] = rows.map((row) => row.id);
		// Put A, B, C last, in that order, before review starts.
		const all = withTail(await order(inConsole(id)), [a!, b!, c!]);
		await run('subprocessors.reorder', inConsole(id), { ids: all });
		await setReviewedTypes(db, ['subprocessors']);
		return { all, a: a!, b: b!, c: c! };
	}

	// A list that can never apply is refused when the agent sends it, never
	// queued for a person to confirm a sentence about ids nothing names.
	it("under review, an agent's list that is not every subprocessor is refused at once, and nothing waits", async () => {
		const { db, schema } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { all, a, b, c } = await reviewed(id);
			const moved = withTail(all, [c, b, a]);
			for (const wrong of [
				moved.filter((other) => other !== b),
				[...moved, randomUUID()],
				[...moved, a]
			]) {
				expect(
					await caught(run('subprocessors.reorder', agent, { ids: wrong })),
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

	it('under review, a reorder that moves only unpublished subprocessors runs at once', async () => {
		const { db } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { all, a, b, c } = await reviewed(id);
			const ids = withTail(all, [a, c, b]);
			await run('subprocessors.reorder', agent, { ids });
			expect(await order(inConsole(id))).toEqual(ids);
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
			const { all, a, b, c } = await reviewed(id);
			const ids = withTail(all, [c, b, a]);
			const refusal = (await caught(run('subprocessors.reorder', agent, { ids }))) as {
				pendingActionId: string;
			};

			expect(
				await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
			).toEqual({ outcome: 'confirmed' });
			expect(await order(inConsole(id))).toEqual(ids);
			const [event] = await reorderEvents(ids);
			expect(event?.meta).toEqual({
				ids,
				confirmedVia: 'console',
				confirmedBy: id,
				pendingActionId: refusal.pendingActionId
			});
		} finally {
			await setReviewedTypes(db, []);
		}
	});

	it('a pending reorder confirmed after a person reordered the list fails as a conflict', async () => {
		const { db, schema, confirmPendingAction } = await modules();
		const { setReviewedTypes } = await import('../../src/lib/server/ops/review');
		const id = await person();
		const agent = await agentOf(id);
		try {
			const { all, a, b, c } = await reviewed(id);
			const ids = withTail(all, [c, b, a]);
			const refusal = (await caught(run('subprocessors.reorder', agent, { ids }))) as {
				pendingActionId: string;
			};
			const [waiting] = await db
				.select({ input: schema.pendingAction.input })
				.from(schema.pendingAction)
				.where(eq(schema.pendingAction.id, refusal.pendingActionId));
			expect(waiting!.input).toMatchObject({ expectedOrder: all });

			// The person orders the list otherwise in the console meanwhile.
			const theirs = withTail(all, [b, a, c]);
			await run('subprocessors.reorder', inConsole(id), { ids: theirs });

			expect(
				await confirmPendingAction(db, { id: refusal.pendingActionId, staffId: id, via: 'console' })
			).toMatchObject({ outcome: 'failed', error: { code: 'conflict', field: 'expectedOrder' } });
			expect(await order(inConsole(id))).toEqual(theirs);
			expect(await reorderEvents(ids)).toEqual([]);

			// An agent that sends the order it read before that change is refused
			// at once, and nothing waits.
			expect(
				await caught(run('subprocessors.reorder', agent, { ids, expectedOrder: all }))
			).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		} finally {
			await setReviewedTypes(db, []);
		}
	});
});
