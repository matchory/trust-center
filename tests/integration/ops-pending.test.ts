import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * What an agent may not do alone waits for its person (operations spec §Agent
 * modes): confirmed, it runs once and is audited as the person's with the
 * agent beside them; rejected, revoked or left for 24 hours, it never runs.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-pending-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { defineOperation, actorToAudit } = await import('../../src/lib/server/ops/define');
	const { registerOperation } = await import('../../src/lib/server/ops/registry');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const pending = await import('../../src/lib/server/ops/pending');
	const { OpError } = await import('../../src/lib/server/ops/errors');
	const { recordEvent } = await import('../../src/lib/server/audit');
	return {
		db: getDb(),
		schema,
		defineOperation,
		actorToAudit,
		registerOperation,
		runOperation,
		pending,
		OpError,
		recordEvent
	};
}

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const keys: string[] = [];
let runs = 0;
/** Set to make the next run kill its own connection, as a crash would. */
let crashNext = false;

/**
 * Sets a `setting` row's value, refusing (`conflict`) when the row no longer
 * holds the value the caller saw: the shape of every update operation's
 * `expectedUpdatedAt`, on a table nothing else here touches.
 */
beforeAll(async () => {
	const { defineOperation, registerOperation, recordEvent, actorToAudit, OpError, schema } =
		await modules();
	registerOperation(
		defineOperation({
			name: 'test_pending.set',
			title: 'Set test value',
			summary: 'Set a test value.',
			role: 'approver',
			scope: null,
			agent: 'confirm',
			input: z.object({ key: z.string(), expected: z.string(), value: z.string() }),
			output: z.object({ ok: z.boolean() }),
			describe: (input) => `Set ${input.key} to ${input.value}`,
			run: async (ctx, input) => {
				runs += 1;
				if (crashNext) {
					crashNext = false;
					await ctx.db.execute(sql`SELECT pg_terminate_backend(pg_backend_pid())`);
				}
				const [row] = await ctx.db
					.select()
					.from(schema.setting)
					.where(eq(schema.setting.key, input.key))
					.for('update');
				if ((row?.value as { v?: string } | undefined)?.v !== input.expected) {
					throw new OpError('conflict', { field: 'expectedUpdatedAt' });
				}
				await ctx.db
					.update(schema.setting)
					.set({ value: { v: input.value } })
					.where(eq(schema.setting.key, input.key));
				await recordEvent(ctx.db, {
					action: 'test_pending.set',
					actor: actorToAudit(ctx.actor),
					subjectType: 'test',
					subjectId: input.key,
					meta: { ...ctx.confirmation }
				});
				return { ok: true };
			}
		})
	);
});

afterAll(async () => {
	const { db, schema } = await modules();
	if (grants.length > 0) {
		await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	if (clients.length > 0) {
		await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
	}
	if (staff.length > 0)
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
	if (keys.length > 0) await db.delete(schema.setting).where(inArray(schema.setting.key, keys));
});

async function person(role: 'admin' | 'approver' = 'approver'): Promise<string> {
	const { db, schema } = await modules();
	const id = await seedStaff(db);
	staff.push(id);
	if (role === 'admin') {
		await db.update(schema.staffUser).set({ role }).where(eq(schema.staffUser.id, id));
	}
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

/** An agent's request to set a fresh key from 'a' to 'b', left pending. */
async function pendingSet(agent: Awaited<ReturnType<typeof agentOf>>) {
	const { db, schema, runOperation, OpError } = await modules();
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	const key = `ops-pending-${randomUUID()}`;
	keys.push(key);
	await db.insert(schema.setting).values({ key, value: { v: 'a' } });
	try {
		await runOperation(getOperation('test_pending.set')!, agent, {
			key,
			expected: 'a',
			value: 'b'
		});
	} catch (error) {
		if (error instanceof OpError && error.code === 'confirmation_required') {
			return { key, id: error.pendingActionId! };
		}
		throw error;
	}
	throw new Error('expected the agent call to wait for confirmation');
}

async function valueOf(key: string) {
	const { db, schema } = await modules();
	const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, key));
	return (row?.value as { v: string }).v;
}

async function events(action: string, subjectId: string) {
	const { db, schema } = await modules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.action, action), eq(schema.auditEvent.subjectId, subjectId)));
}

async function rowOf(id: string) {
	const { db, schema } = await modules();
	const [row] = await db.select().from(schema.pendingAction).where(eq(schema.pendingAction.id, id));
	return row!;
}

async function caught(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error('expected a refusal');
}

/**
 * `db`, whose `nth` statement of `method` on `table` kills its own connection
 * instead of running, as the process dying at that point would: nothing after
 * it reaches the database, inside a transaction or out of one.
 */
async function crashingAt(method: 'update' | 'insert', table: unknown, nth: number) {
	const { db } = await modules();
	type Handle = typeof db;
	let seen = 0;
	const crash = (handle: Handle): unknown => {
		const chain: unknown = new Proxy(() => {}, {
			get: (_target, property) =>
				property === 'then'
					? (_resolve: unknown, reject: (cause: unknown) => void) =>
							handle
								.execute(sql`SELECT pg_terminate_backend(pg_backend_pid())`)
								.then(() => reject(new Error('crashed')), reject)
					: () => chain
		});
		return chain;
	};
	const wrap = <T extends object>(target: T): T =>
		new Proxy(target, {
			get(inner, property) {
				const real = inner as unknown as Handle;
				if (property === method) {
					return (on: never) => {
						if (on !== table) return real[method](on);
						seen += 1;
						return seen === nth ? crash(real) : real[method](on);
					};
				}
				if (property === 'transaction') {
					return (run: (tx: unknown) => unknown) =>
						real.transaction((tx) => run(wrap(tx)) as Promise<unknown>);
				}
				const value = Reflect.get(inner, property, inner);
				return typeof value === 'function' ? value.bind(inner) : value;
			}
		});
	return wrap(db);
}

describe('pending actions', () => {
	it('confirm runs the operation once as the person, with via, confirmedVia and who confirmed which action', async () => {
		const { db, pending } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const { key, id: pendingId } = await pendingSet(agent);
		const before = runs;

		const result = await pending.confirmPendingAction(db, {
			id: pendingId,
			staffId: id,
			via: 'console'
		});

		expect(result.outcome).toBe('confirmed');
		expect(runs).toBe(before + 1);
		expect(await valueOf(key)).toBe('b');
		const [event] = await events('test_pending.set', key);
		expect(event).toMatchObject({
			actorType: 'staff',
			actorId: id,
			actorGrantId: agent.via.grantId,
			actorClientHost: 'agent.example',
			meta: { confirmedVia: 'console', confirmedBy: id, pendingActionId: pendingId }
		});
		expect(await rowOf(pendingId)).toMatchObject({
			outcome: 'confirmed',
			confirmedVia: 'console'
		});
		expect(await events('pending_action.confirmed', pendingId)).toHaveLength(1);
	});

	it('confirm is idempotent', async () => {
		const { db, pending } = await modules();
		const id = await person();
		const { key, id: pendingId } = await pendingSet(await agentOf(id));
		const before = runs;

		const results = await Promise.allSettled([
			pending.confirmPendingAction(db, { id: pendingId, staffId: id, via: 'console' }),
			pending.confirmPendingAction(db, { id: pendingId, staffId: id, via: 'elicitation' })
		]);

		const fulfilled = results.filter((result) => result.status === 'fulfilled');
		const rejected = results.filter((result) => result.status === 'rejected');
		expect(fulfilled).toHaveLength(1);
		expect(rejected).toHaveLength(1);
		expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'conflict' });
		expect(runs).toBe(before + 1);
		expect(await events('test_pending.set', key)).toHaveLength(1);
	});

	it('confirming a stale pending action fails cleanly', async () => {
		const { db, schema, pending } = await modules();
		const id = await person();
		const { key, id: pendingId } = await pendingSet(await agentOf(id));
		// The person changes the value after the agent asked.
		await db
			.update(schema.setting)
			.set({ value: { v: 'changed' } })
			.where(eq(schema.setting.key, key));

		const result = await pending.confirmPendingAction(db, {
			id: pendingId,
			staffId: id,
			via: 'console'
		});

		expect(result.outcome).toBe('failed');
		expect(result.error).toMatchObject({ code: 'conflict' });
		expect(await valueOf(key)).toBe('changed');
		expect(await events('test_pending.set', key)).toHaveLength(0);
		expect(await rowOf(pendingId)).toMatchObject({ outcome: 'failed' });
		const [failure] = await events('pending_action.failed', pendingId);
		expect(failure).toMatchObject({
			actorId: id,
			meta: { operation: 'test_pending.set', confirmedVia: 'console', error: 'conflict' }
		});
		expect(await events('pending_action.confirmed', pendingId)).toHaveLength(0);
	});

	// The connection dying mid-operation is the crash: nothing after the claim
	// reaches the database. The claim must go with it, or the action is decided
	// with no outcome and nothing ever retries or expires it.
	it('a crash while confirming leaves the action undecided, and it can be confirmed again', async () => {
		const { db, pending } = await modules();
		const id = await person();
		const { key, id: pendingId } = await pendingSet(await agentOf(id));
		crashNext = true;

		await expect(
			pending.confirmPendingAction(db, { id: pendingId, staffId: id, via: 'console' })
		).rejects.toThrow();

		expect(await rowOf(pendingId)).toMatchObject({ decidedAt: null, outcome: null });
		expect(await valueOf(key)).toBe('a');
		expect(
			(await pending.confirmPendingAction(db, { id: pendingId, staffId: id, via: 'console' }))
				.outcome
		).toBe('confirmed');
		expect(await valueOf(key)).toBe('b');
	});

	// A decision that is not a confirmation is the same three writes: the claim,
	// the outcome, the event. Stopped between them, the action was decided with
	// no outcome, its input kept, and nothing left to retry or expire it.
	it('a crash while rejecting leaves the action undecided, and it can be rejected again', async () => {
		const { db, schema, pending } = await modules();
		const id = await person();
		const { id: pendingId } = await pendingSet(await agentOf(id));

		// The first update of the row is the claim; the second writes the outcome.
		await expect(
			pending.rejectPendingAction(await crashingAt('update', schema.pendingAction, 2), {
				id: pendingId,
				staffId: id
			})
		).rejects.toThrow();
		expect(await rowOf(pendingId)).toMatchObject({ decidedAt: null, outcome: null });

		// And between the outcome and its event.
		await expect(
			pending.rejectPendingAction(await crashingAt('insert', schema.auditEvent, 1), {
				id: pendingId,
				staffId: id
			})
		).rejects.toThrow();
		expect(await rowOf(pendingId)).toMatchObject({ decidedAt: null, outcome: null });

		await pending.rejectPendingAction(db, { id: pendingId, staffId: id });
		expect(await rowOf(pendingId)).toMatchObject({ outcome: 'rejected', input: {} });
		expect(await events('pending_action.rejected', pendingId)).toHaveLength(1);
	});

	it("a crash while rejecting a grant's actions leaves them all undecided", async () => {
		const { db, schema, pending } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const first = await pendingSet(agent);
		const second = await pendingSet(agent);

		// After the first action's event, before the second's.
		await expect(
			pending.rejectGrantPendingActions(await crashingAt('insert', schema.auditEvent, 2), {
				grantId: agent.via.grantId
			})
		).rejects.toThrow();
		for (const action of [first, second]) {
			expect(await rowOf(action.id)).toMatchObject({ decidedAt: null, outcome: null });
			expect(await events('pending_action.rejected', action.id)).toHaveLength(0);
		}

		expect(await pending.rejectGrantPendingActions(db, { grantId: agent.via.grantId })).toBe(2);
		for (const action of [first, second]) {
			expect(await events('pending_action.rejected', action.id)).toHaveLength(1);
		}
	});

	it('a crash while expiring leaves the lapsed actions for the next sweep', async () => {
		const { db, schema, pending } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const first = await pendingSet(agent);
		const second = await pendingSet(agent);
		await db
			.update(schema.pendingAction)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(schema.pendingAction.grantId, agent.via.grantId));
		const scope = { grantIds: [agent.via.grantId] };

		await expect(
			pending.expirePendingActions(
				await crashingAt('insert', schema.auditEvent, 2),
				new Date(),
				scope
			)
		).rejects.toThrow();
		for (const action of [first, second]) {
			expect(await rowOf(action.id)).toMatchObject({ decidedAt: null, outcome: null });
			expect(await events('pending_action.rejected', action.id)).toHaveLength(0);
		}

		expect(await pending.expirePendingActions(db, new Date(), scope)).toBe(2);
		for (const action of [first, second]) {
			expect(await rowOf(action.id)).toMatchObject({ outcome: 'expired' });
			expect(await events('pending_action.rejected', action.id)).toHaveLength(1);
		}
	});

	it("only the grant's person or an admin may confirm", async () => {
		const { db, pending } = await modules();
		const owner = await person();
		const { key, id: pendingId } = await pendingSet(await agentOf(owner));

		expect(
			await caught(
				pending.confirmPendingAction(db, { id: pendingId, staffId: await person(), via: 'console' })
			)
		).toMatchObject({ code: 'forbidden' });
		expect(await rowOf(pendingId)).toMatchObject({ decidedAt: null });

		const admin = await person('admin');
		expect(
			(await pending.confirmPendingAction(db, { id: pendingId, staffId: admin, via: 'console' }))
				.outcome
		).toBe('confirmed');
		// Still the person's action, decided by the admin.
		const [event] = await events('test_pending.set', key);
		expect(event).toMatchObject({ actorId: owner });
		const [decision] = await events('pending_action.confirmed', pendingId);
		expect(decision).toMatchObject({ actorId: admin });
	});

	it('a rejected pending action never runs and is audited', async () => {
		const { db, pending } = await modules();
		const id = await person();
		const { key, id: pendingId } = await pendingSet(await agentOf(id));

		await pending.rejectPendingAction(db, { id: pendingId, staffId: id });

		expect(await rowOf(pendingId)).toMatchObject({ outcome: 'rejected' });
		expect(await valueOf(key)).toBe('a');
		const [event] = await events('pending_action.rejected', pendingId);
		expect(event).toMatchObject({ actorId: id, meta: { reason: 'rejected' } });
		expect(
			await caught(pending.confirmPendingAction(db, { id: pendingId, staffId: id, via: 'console' }))
		).toMatchObject({ code: 'conflict' });
	});

	it('revoking the grant rejects its pending actions', async () => {
		const { db, pending } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const first = await pendingSet(agent);
		const second = await pendingSet(agent);

		expect(await pending.rejectGrantPendingActions(db, { grantId: agent.via.grantId })).toBe(2);

		expect(await rowOf(first.id)).toMatchObject({ outcome: 'rejected' });
		expect(await rowOf(second.id)).toMatchObject({ outcome: 'rejected' });
		const [event] = await events('pending_action.rejected', first.id);
		expect(event).toMatchObject({ actorType: 'system', meta: { reason: 'revoked' } });
	});

	// A call that verified its token just before the revocation creates its
	// pending action just after the revocation rejected the others: nothing
	// sweeps that one, so the decision itself must refuse a revoked grant.
	it('a pending action left on a revoked grant can be neither confirmed nor listed', async () => {
		const { db, schema, pending } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const live = await pendingSet(await agentOf(id));
		const { key, id: pendingId } = await pendingSet(agent);
		await db
			.update(schema.oauthGrant)
			.set({ revokedAt: new Date() })
			.where(eq(schema.oauthGrant.id, agent.via.grantId));
		const before = runs;

		expect(
			await caught(pending.confirmPendingAction(db, { id: pendingId, staffId: id, via: 'console' }))
		).toMatchObject({ code: 'conflict' });

		expect(runs).toBe(before);
		expect(await valueOf(key)).toBe('a');
		expect(await rowOf(pendingId)).toMatchObject({ decidedAt: null, outcome: null });
		// The person's other agent's request is listed; this one is not.
		expect((await pending.listPendingActions(db, { staffId: id })).map((row) => row.id)).toEqual([
			live.id
		]);
	});

	it('expire marks actions older than 24 hours expired and audits them', async () => {
		const { db, schema, pending } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const old = await pendingSet(agent);
		const fresh = await pendingSet(agent);
		await db
			.update(schema.pendingAction)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(schema.pendingAction.id, old.id));

		// Scoped to this file's grants: another file's lapsed actions are theirs.
		expect(await pending.expirePendingActions(db, new Date(), { grantIds: grants })).toBe(1);

		expect(await rowOf(old.id)).toMatchObject({ outcome: 'expired' });
		expect(await rowOf(fresh.id)).toMatchObject({ decidedAt: null });
		const [event] = await events('pending_action.rejected', old.id);
		expect(event).toMatchObject({ actorType: 'system', meta: { reason: 'expired' } });
		expect(
			await caught(pending.confirmPendingAction(db, { id: old.id, staffId: id, via: 'console' }))
		).toMatchObject({ code: 'conflict' });
	});

	it("lists a person's undecided actions with their agent's host", async () => {
		const { db, pending } = await modules();
		const id = await person();
		const { id: pendingId } = await pendingSet(await agentOf(id));

		const rows = await pending.listPendingActions(db, { staffId: id });
		expect(rows).toEqual([
			expect.objectContaining({
				id: pendingId,
				operation: 'test_pending.set',
				clientHost: 'agent.example',
				description: expect.stringMatching(/^Set ops-pending-.* to b$/)
			})
		]);
	});

	// A pending action stores an input (a whole file, for an upload) until it
	// is decided, so what one grant may leave waiting is bounded.
	it('a grant with too many undecided actions is refused another until one is decided', async () => {
		const { db, pending } = await modules();
		const id = await person();
		const agent = await agentOf(id);
		const other = await agentOf(id);
		const waiting: string[] = [];
		for (let index = 0; index < pending.PENDING_ACTIONS_PER_GRANT; index += 1) {
			waiting.push((await pendingSet(agent)).id);
		}

		expect(await caught(pendingSet(agent))).toMatchObject({
			code: 'precondition',
			detail: expect.stringContaining(`${pending.PENDING_ACTIONS_PER_GRANT} `)
		});
		expect(
			(await pending.listPendingActions(db, { staffId: id })).filter(
				(row) => row.grantId === agent.via.grantId
			)
		).toHaveLength(pending.PENDING_ACTIONS_PER_GRANT);

		// The bound is the grant's, not the person's.
		await pendingSet(other);

		await pending.rejectPendingAction(db, { id: waiting[0]!, staffId: id });
		await pendingSet(agent);
	});
});

// What became of a pending action, read by the client that caused it (S1a:
// the REST binding behind a 202's `Location`-less body).
describe('pending_actions.get', () => {
	async function get(actor: Parameters<typeof runGet>[0], id: string) {
		return runGet(actor, id);
	}
	async function runGet(
		actor: {
			kind: 'staff';
			staffId: string;
			via: { kind: 'console' } | { kind: 'oauth'; grantId: string; clientHost: string };
		},
		id: string
	) {
		const { runOperation } = await modules();
		const { getOperation } = await import('../../src/lib/server/ops/registry');
		return runOperation(getOperation('pending_actions.get')!, actor, { id });
	}

	it('a grant reads its own pending action as waiting', async () => {
		const agent = await agentOf(await person());
		const { id } = await pendingSet(agent);

		expect(await get(agent, id)).toMatchObject({
			id,
			operation: 'test_pending.set',
			state: 'waiting',
			decidedAt: null,
			description: expect.stringMatching(/^Set ops-pending-.* to b$/)
		});
	});

	it('after confirming it reads confirmed, after rejecting rejected', async () => {
		const { db, pending } = await modules();
		const staffId = await person();
		const agent = await agentOf(staffId);
		const confirmed = (await pendingSet(agent)).id;
		const rejected = (await pendingSet(agent)).id;
		await pending.confirmPendingAction(db, { id: confirmed, staffId, via: 'console' });
		await pending.rejectPendingAction(db, { id: rejected, staffId });

		expect(await get(agent, confirmed)).toMatchObject({ state: 'confirmed' });
		expect(((await get(agent, confirmed)) as { decidedAt: string }).decidedAt).toEqual(
			expect.any(String)
		);
		expect(await get(agent, rejected)).toMatchObject({ state: 'rejected' });
	});

	it('past expiresAt with no outcome it reads expired', async () => {
		const { db, schema, pending } = await modules();
		const agent = await agentOf(await person());
		const { id } = await pendingSet(agent);
		await db
			.update(schema.pendingAction)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(schema.pendingAction.id, id));

		try {
			expect(await get(agent, id)).toMatchObject({ state: 'expired', decidedAt: null });
		} finally {
			// Expired here, so the lapsed row is not left for "expire marks actions
			// older than 24 hours" to count: it sweeps every grant in `grants`.
			await pending.expirePendingActions(db, new Date(), { grantIds: [agent.via.grantId] });
		}
	});

	it('another grant gets not_found', async () => {
		const staffId = await person();
		const { id } = await pendingSet(await agentOf(staffId));

		expect(await caught(get(await agentOf(staffId), id))).toMatchObject({ code: 'not_found' });
	});

	it('the console gets not_found', async () => {
		const staffId = await person();
		const { id } = await pendingSet(await agentOf(staffId));

		expect(
			await caught(get({ kind: 'staff', staffId, via: { kind: 'console' } }, id))
		).toMatchObject({
			code: 'not_found'
		});
	});
});
