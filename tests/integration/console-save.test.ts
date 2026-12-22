import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ICO_1PX, PNG_1PX } from '../helpers/images';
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
	const { getStorage } = await import('../../src/lib/server/storage');
	const { createControlGroup } = await import('../../src/lib/server/content/controls');
	return {
		db: getDb(),
		schema,
		getOperation,
		runOperation,
		runConsoleOperations,
		OpError,
		getStorage,
		createControlGroup
	};
}

const staff: string[] = [];
const controls: string[] = [];
const groups: string[] = [];
const subprocessors: string[] = [];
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
	if (subprocessors.length > 0)
		await db.delete(schema.subprocessor).where(inArray(schema.subprocessor.id, subprocessors));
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

	describe('an object a step replaces', () => {
		/** A subprocessor with a logo, and the step that replaces it. */
		async function withLogo() {
			const { db, schema, runOperation, getOperation, getStorage } = await modules();
			const { event } = await fixture();
			const actor = { kind: 'staff' as const, staffId: staff.at(-1)!, via: { kind: 'console' } };
			const run = (name: string, input: unknown) =>
				runOperation(getOperation(name)!, actor as never, input, { locale: 'en' });
			const row = (await run('subprocessors.create', {
				slug: `cs-${randomUUID().slice(0, 8)}`,
				name: 'Hoster',
				legalEntity: 'Hoster GmbH',
				country: 'DE',
				region: 'EU'
			})) as { id: string; updatedAt: string };
			subprocessors.push(row.id);
			const { updatedAt } = (await run('subprocessors.set_logo', {
				id: row.id,
				expectedUpdatedAt: row.updatedAt,
				logo: { contentBase64: Buffer.from(PNG_1PX).toString('base64') }
			})) as { updatedAt: string };
			const keyNow = async () =>
				(
					await db
						.select({ key: schema.subprocessor.logoStorageKey })
						.from(schema.subprocessor)
						.where(eq(schema.subprocessor.id, row.id))
				)[0]!.key;
			const replace = {
				op: getOperation('subprocessors.set_logo')!,
				input: () => ({
					id: row.id,
					expectedUpdatedAt: updatedAt,
					logo: { contentBase64: Buffer.from(ICO_1PX).toString('base64') }
				})
			};
			return { event, row, replace, keyNow, storage: getStorage(), getOperation };
		}

		it('is deleted once the whole save has committed, not before', async () => {
			const { runConsoleOperations } = await modules();
			const { event, replace, keyNow, storage } = await withLogo();
			const old = await keyNow();
			// Read on another connection, so it sees only what has committed.
			const seen: { key: string; stored: string | null }[] = [];
			const remove = vi.spyOn(storage, 'delete').mockImplementation(async (key) => {
				seen.push({ key, stored: await keyNow() });
			});
			try {
				await runConsoleOperations(event, [replace]);
			} finally {
				remove.mockRestore();
			}
			expect(seen).toEqual([{ key: old, stored: await keyNow() }]);
			expect(seen[0]!.stored).not.toBe(old);
		});

		it('is kept when a later step is refused', async () => {
			const { runConsoleOperations, OpError } = await modules();
			const { event, row, replace, keyNow, storage, getOperation } = await withLogo();
			const old = await keyNow();
			const remove = vi.spyOn(storage, 'delete');
			try {
				await expect(
					runConsoleOperations(event, [
						replace,
						{
							op: getOperation('subprocessors.set_translations')!,
							input: (previous) => ({
								id: row.id,
								expectedUpdatedAt: (previous as { updatedAt: string }).updatedAt,
								translations: { en: { purpose: 'Hosting' } }
							})
						}
					])
				).rejects.toBeInstanceOf(OpError);
				expect(remove.mock.calls.map(([key]) => key)).not.toContain(old);
			} finally {
				remove.mockRestore();
			}
			expect(await keyNow()).toBe(old);
			expect(await storage.stat(old!)).not.toBeNull();
		});
	});

	it('no steps is a no-op', async () => {
		const { runConsoleOperations } = await modules();
		const { event } = await fixture();
		await expect(runConsoleOperations(event, [])).resolves.toEqual([]);
	});
});
