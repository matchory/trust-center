import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * The runner every transport calls (operations spec §Operations): the person
 * is re-read per call, the role checked, the input parsed, the agent mode
 * applied, and the work done in one transaction. Test-only operations,
 * registered here under a `test_ops.` prefix.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-run-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { defineOperation } = await import('../../src/lib/server/ops/define');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { OpError } = await import('../../src/lib/server/ops/errors');
	return { db: getDb(), schema, defineOperation, runOperation, OpError };
}

const staff: string[] = [];
const grants: string[] = [];
const clients: string[] = [];
const settingKeys: string[] = [];

afterAll(async () => {
	const { db, schema } = await modules();
	// Referencing rows first: pending actions and tokens point at grants, grants
	// at clients and staff.
	if (grants.length > 0) {
		await db.delete(schema.pendingAction).where(inArray(schema.pendingAction.grantId, grants));
		await db.delete(schema.oauthGrant).where(inArray(schema.oauthGrant.id, grants));
	}
	if (clients.length > 0) {
		await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.id, clients));
	}
	if (staff.length > 0)
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
	if (settingKeys.length > 0) {
		await db.delete(schema.setting).where(inArray(schema.setting.key, settingKeys));
	}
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

/** An agent connected by `staffId`, so a pending action has a grant to name. */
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

async function caught(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error('expected the operation to be refused');
}

describe('runOperation', () => {
	it('refuses a disabled staff member', async () => {
		const { db, schema, defineOperation, runOperation } = await modules();
		const op = defineOperation({
			name: 'test_ops.anything',
			title: 'Test anything',
			summary: 'Anything.',
			role: 'approver',
			scope: null,
			agent: 'allowed',
			input: z.object({}),
			output: z.object({ ok: z.boolean() }),
			run: async () => ({ ok: true })
		});
		const id = await person();
		await db
			.update(schema.staffUser)
			.set({ disabledAt: new Date() })
			.where(eq(schema.staffUser.id, id));

		expect(await caught(runOperation(op, inConsole(id), {}))).toMatchObject({ code: 'forbidden' });
	});

	it('role is read per call', async () => {
		const { db, schema, defineOperation, runOperation } = await modules();
		const op = defineOperation({
			name: 'test_ops.admin_only',
			title: 'Test admin only',
			summary: 'Admin only.',
			role: 'admin',
			scope: null,
			agent: 'allowed',
			input: z.object({}),
			output: z.object({ ok: z.boolean() }),
			run: async () => ({ ok: true })
		});
		const id = await person('admin');

		expect(await runOperation(op, inConsole(id), {})).toEqual({ ok: true });
		await db.update(schema.staffUser).set({ role: 'approver' }).where(eq(schema.staffUser.id, id));
		expect(await caught(runOperation(op, inConsole(id), {}))).toMatchObject({ code: 'forbidden' });
	});

	it('invalid input names the field', async () => {
		const { defineOperation, runOperation } = await modules();
		const op = defineOperation({
			name: 'test_ops.with_slug',
			title: 'Test with slug',
			summary: 'With a slug.',
			role: 'approver',
			scope: null,
			agent: 'allowed',
			input: z.object({ slug: z.string().regex(/^[a-z]+$/) }),
			output: z.object({}),
			run: async () => ({})
		});

		expect(
			await caught(runOperation(op, inConsole(await person()), { slug: 'Not A Slug' }))
		).toMatchObject({ code: 'invalid', field: 'slug' });
	});

	it('agent mode confirm returns confirmation_required and creates a pending action', async () => {
		const { db, schema, defineOperation, runOperation } = await modules();
		let ran = 0;
		const op = defineOperation({
			name: 'test_ops.publish',
			title: 'Test publish',
			summary: 'Publish something.',
			role: 'approver',
			scope: null,
			agent: 'confirm',
			input: z.object({ id: z.string() }),
			output: z.object({}),
			describe: (input) => `Publish ${input.id}`,
			run: async () => {
				ran += 1;
				return {};
			}
		});
		const agent = await agentOf(await person());

		const error = (await caught(runOperation(op, agent, { id: 'x' }))) as {
			code: string;
			pendingActionId?: string;
		};
		expect(error.code).toBe('confirmation_required');
		expect(error.pendingActionId).toEqual(expect.any(String));
		expect(ran).toBe(0);

		const [pending] = await db
			.select()
			.from(schema.pendingAction)
			.where(eq(schema.pendingAction.id, error.pendingActionId!));
		expect(pending).toMatchObject({
			grantId: agent.via.grantId,
			operation: 'test_ops.publish',
			input: { id: 'x' },
			description: 'Publish x',
			decidedAt: null
		});
		// 24 hours to decide (operations spec §Agent modes).
		const hours = (pending!.expiresAt.getTime() - pending!.createdAt.getTime()) / 3_600_000;
		expect(Math.round(hours)).toBe(24);
	});

	it('an agent mode chosen from the current state is honoured', async () => {
		const { defineOperation, runOperation } = await modules();
		const op = defineOperation({
			name: 'test_ops.conditional',
			title: 'Test conditional',
			summary: 'Conditional.',
			role: 'approver',
			scope: null,
			agent: (input: { publish: boolean }) => (input.publish ? 'confirm' : 'allowed'),
			input: z.object({ publish: z.boolean() }),
			output: z.object({ ok: z.boolean() }),
			run: async () => ({ ok: true })
		});
		const agent = await agentOf(await person());

		expect(await runOperation(op, agent, { publish: false })).toEqual({ ok: true });
		expect(await caught(runOperation(op, agent, { publish: true }))).toMatchObject({
			code: 'confirmation_required'
		});
	});

	it('an operation an agent may never call is forbidden to one', async () => {
		const { defineOperation, runOperation } = await modules();
		const op = defineOperation({
			name: 'test_ops.never',
			title: 'Test never',
			summary: 'Never through an agent.',
			role: 'approver',
			scope: null,
			agent: 'never',
			input: z.object({}),
			output: z.object({ ok: z.boolean() }),
			run: async () => ({ ok: true })
		});
		const id = await person();

		expect(await caught(runOperation(op, await agentOf(id), {}))).toMatchObject({
			code: 'forbidden'
		});
		expect(await runOperation(op, inConsole(id), {})).toEqual({ ok: true });
	});

	it('console actor ignores agent mode', async () => {
		const { defineOperation, runOperation } = await modules();
		const op = defineOperation({
			name: 'test_ops.console_publish',
			title: 'Test console publish',
			summary: 'Publish from the console.',
			role: 'approver',
			scope: null,
			agent: 'confirm',
			input: z.object({}),
			output: z.object({ ok: z.boolean() }),
			run: async () => ({ ok: true })
		});

		expect(await runOperation(op, inConsole(await person()), {})).toEqual({ ok: true });
	});

	it('run executes inside a transaction', async () => {
		const { db, schema, defineOperation, runOperation } = await modules();
		const key = `ops-run-${randomUUID()}`;
		settingKeys.push(key);
		const op = defineOperation({
			name: 'test_ops.half_done',
			title: 'Test half done',
			summary: 'Writes, then fails.',
			role: 'approver',
			scope: null,
			agent: 'allowed',
			input: z.object({}),
			output: z.object({}),
			run: async (ctx) => {
				await ctx.db.insert(schema.setting).values({ key, value: {} });
				throw new Error('after the insert');
			}
		});

		await expect(runOperation(op, inConsole(await person()), {})).rejects.toThrow(
			'after the insert'
		);
		expect(await db.select().from(schema.setting).where(eq(schema.setting.key, key))).toEqual([]);
	});

	it('a unique violation is a conflict on the field the operation names', async () => {
		const { db, schema, defineOperation, runOperation } = await modules();
		const key = `ops-run-${randomUUID()}`;
		settingKeys.push(key);
		await db.insert(schema.setting).values({ key, value: {} });
		const op = defineOperation({
			name: 'test_ops.duplicate',
			title: 'Test duplicate',
			summary: 'Inserts a taken key.',
			role: 'approver',
			scope: null,
			agent: 'allowed',
			uniqueField: 'key',
			input: z.object({}),
			output: z.object({}),
			run: async (ctx) => {
				await ctx.db.insert(schema.setting).values({ key, value: {} });
				return {};
			}
		});

		expect(await caught(runOperation(op, inConsole(await person()), {}))).toMatchObject({
			code: 'conflict',
			field: 'key'
		});
	});

	it('hands the person and their role to the operation', async () => {
		const { defineOperation, runOperation } = await modules();
		const op = defineOperation({
			name: 'test_ops.whoami',
			title: 'Test whoami',
			summary: 'Who am I.',
			role: 'approver',
			scope: null,
			agent: 'allowed',
			input: z.object({}),
			output: z.object({ staffId: z.string(), role: z.string(), kind: z.string() }),
			run: async (ctx) => {
				if (ctx.actor.kind !== 'staff') throw new Error('expected a person');
				return { staffId: ctx.actor.staffId, role: ctx.actor.role, kind: ctx.actor.via.kind };
			}
		});
		const id = await person('admin');

		expect(await runOperation(op, await agentOf(id), {})).toEqual({
			staffId: id,
			role: 'admin',
			kind: 'oauth'
		});
	});
});
