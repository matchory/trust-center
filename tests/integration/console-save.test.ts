import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedStaff } from '../setup/fixtures';

/**
 * A console save runs several operations in one transaction: all of them or
 * none, each step's output carrying the version the next one expects.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'console-save-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	await import('../../src/lib/server/ops/index');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const { runConsoleOperations } = await import('../../src/lib/server/ops/adapters/form');
	const { OpError } = await import('../../src/lib/server/ops/errors');
	const { createControlGroup } = await import('../../src/lib/server/content/controls');
	return {
		db: getDb(),
		schema,
		getOperation,
		runOperation,
		runConsoleOperations,
		OpError,
		createControlGroup
	};
}

const staff: string[] = [];
const controls: string[] = [];
const groups: string[] = [];
let groupId: string;

beforeAll(async () => {
	const { db, createControlGroup } = await modules();
	groupId = await createControlGroup(db, { slug: `console-save-${randomUUID().slice(0, 8)}` });
	groups.push(groupId);
});

afterAll(async () => {
	const { db, schema } = await modules();
	if (controls.length > 0)
		await db.delete(schema.control).where(inArray(schema.control.id, controls));
	if (groups.length > 0)
		await db.delete(schema.controlGroup).where(inArray(schema.controlGroup.id, groups));
	if (staff.length > 0)
		await db.delete(schema.staffUser).where(inArray(schema.staffUser.id, staff));
});

type AdminControl = { id: string; slug: string; updatedAt: string; status: string };

async function fixture() {
	const { db, schema, getOperation, runOperation } = await modules();
	const staffId = await seedStaff(db);
	staff.push(staffId);
	const created = (await runOperation(
		getOperation('controls.create')!,
		{ kind: 'staff', staffId, via: { kind: 'console' } },
		{ slug: `cs-${randomUUID().slice(0, 8)}`, groupId, status: 'implemented' },
		{ locale: 'en' }
	)) as AdminControl;
	controls.push(created.id);
	const event = {
		locals: { staff: { id: staffId }, locale: 'en' },
		getClientAddress: () => '127.0.0.1'
	} as never;
	return { db, schema, event, created, getOperation };
}

function updateInput(current: AdminControl, overrides: Record<string, unknown> = {}) {
	return {
		id: current.id,
		expectedUpdatedAt: current.updatedAt,
		slug: current.slug,
		groupId,
		status: 'in_progress',
		position: 0,
		published: false,
		evidence: [],
		...overrides
	};
}

async function auditCount(controlId: string) {
	const { db, schema } = await modules();
	const rows = await db
		.select()
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.subjectId, controlId),
				inArray(schema.auditEvent.action, ['control.updated', 'control.translation.updated'])
			)
		);
	return rows.length;
}

async function statusOf(controlId: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.select({ status: schema.control.status })
		.from(schema.control)
		.where(eq(schema.control.id, controlId));
	return row!.status;
}

describe('runConsoleOperations', () => {
	it('applies both steps and chains the version', async () => {
		const { runConsoleOperations } = await modules();
		const { event, created, getOperation, db, schema } = await fixture();

		await runConsoleOperations(event, [
			{ op: getOperation('controls.update')!, input: () => updateInput(created) },
			{
				op: getOperation('controls.set_translations')!,
				input: (previous) => ({
					id: created.id,
					expectedUpdatedAt: (previous as { updatedAt: string }).updatedAt,
					translations: { en: { title: 'Saved together' } }
				})
			}
		]);

		expect(await statusOf(created.id)).toBe('in_progress');
		const [t] = await db
			.select()
			.from(schema.controlTranslation)
			.where(eq(schema.controlTranslation.controlId, created.id));
		expect(t).toMatchObject({ title: 'Saved together' });
		expect(await auditCount(created.id)).toBe(2);
	});

	it('a failing second step rolls back the first', async () => {
		const { runConsoleOperations, OpError } = await modules();
		const { event, created, getOperation } = await fixture();

		const error = await runConsoleOperations(event, [
			{ op: getOperation('controls.update')!, input: () => updateInput(created) },
			{
				op: getOperation('controls.set_translations')!,
				input: (previous) => ({
					id: created.id,
					expectedUpdatedAt: (previous as { updatedAt: string }).updatedAt,
					// A locale left blank is "unchanged", not an error, so the refusal comes from
					// a locale that is not enabled.
					translations: { fr: { title: 'Not enabled' } }
				})
			}
		]).catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(OpError);
		expect(error).toMatchObject({ code: 'invalid' });
		expect(await statusOf(created.id)).toBe('implemented');
		expect(await auditCount(created.id)).toBe(0);
	});

	it('a stale first step writes nothing', async () => {
		const { runConsoleOperations, OpError } = await modules();
		const { event, created, getOperation } = await fixture();
		const stale = new Date(Date.parse(created.updatedAt) - 60_000).toISOString();

		const error = await runConsoleOperations(event, [
			{
				op: getOperation('controls.update')!,
				input: () => updateInput(created, { expectedUpdatedAt: stale })
			}
		]).catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(OpError);
		expect(error).toMatchObject({ code: 'conflict', field: 'expectedUpdatedAt' });
		expect(await statusOf(created.id)).toBe('implemented');
		expect(await auditCount(created.id)).toBe(0);
	});

	it('no steps is a no-op', async () => {
		const { runConsoleOperations } = await modules();
		const { event } = await fixture();
		await expect(runConsoleOperations(event, [])).resolves.toEqual([]);
	});
});
