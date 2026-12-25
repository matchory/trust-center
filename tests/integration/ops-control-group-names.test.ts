import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { deleteApiClients } from '../helpers/api-client';
import { caught, inConsole, opsModules, trackPeople } from '../helpers/ops';
import { fakeRequestEvent } from '../helpers/request-event';

const people = trackPeople();
const groups: string[] = [];
const controls: string[] = [];
const principals: string[] = [];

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-group-names-'))
	});
});

afterAll(async () => {
	const { db, schema } = await opsModules();
	if (controls.length > 0) {
		await db.delete(schema.control).where(inArray(schema.control.id, controls));
	}
	if (groups.length > 0) {
		await db.delete(schema.controlGroup).where(inArray(schema.controlGroup.id, groups));
	}
	if (principals.length > 0) await deleteApiClients(db, principals);
	await people.release();
});

type Control = {
	id: string;
	slug: string;
	groupId: string;
	status: string;
	published: boolean;
	updatedAt: string;
};
type Group = { id: string; updatedAt: string };

async function run<T>(name: string, actor: unknown, input: unknown, db?: Db): Promise<T> {
	const { getOperation, runOperation } = await opsModules();
	return (await runOperation(getOperation(name)!, actor as never, input, {
		locale: 'en',
		...(db && { db })
	})) as T;
}

async function newGroup(staffId: string, ...locales: string[]): Promise<Group> {
	const group = await run<Group>('control_groups.create', inConsole(staffId), {
		slug: `named-${randomUUID().slice(0, 8)}`,
		translations: Object.fromEntries(locales.map((locale) => [locale, { name: 'Zugang' }]))
	});
	groups.push(group.id);
	return group;
}

const input = (control: Control, overrides: Partial<Control> = {}) => ({
	id: control.id,
	expectedUpdatedAt: control.updatedAt,
	slug: control.slug,
	groupId: control.groupId,
	status: control.status,
	published: control.published,
	evidence: [],
	ownerStaffId: null,
	reviewIntervalDays: null,
	...overrides
});

async function newControl(staffId: string, groupId: string, published = false): Promise<Control> {
	const control = await run<Control>('controls.create', inConsole(staffId), {
		slug: `named-${randomUUID().slice(0, 8)}`,
		groupId,
		status: 'implemented',
		translations: { de: { title: 'MFA' } }
	});
	controls.push(control.id);
	return published
		? run<Control>('controls.update', inConsole(staffId), input(control, { published: true }))
		: control;
}

async function client(staffId: string) {
	const { db } = await opsModules();
	const store = await import('../../src/lib/server/service-principals/store');
	const scopes = ['content:read' as const, 'content:write' as const, 'content:publish' as const];
	const { id } = await store.createPrincipal(db, {
		name: 'Group names',
		description: '',
		scopes,
		labelIds: [],
		byStaffId: staffId
	});
	principals.push(id);
	const credential = await store.addSecretCredential(db, {
		principalId: id,
		expiresAt: null,
		byStaffId: staffId
	});
	if (typeof credential !== 'object' || credential === null) throw new Error('no credential');
	return {
		kind: 'service' as const,
		principalId: id,
		credentialId: credential.credentialId,
		tokenScopes: scopes
	};
}

const REFUSED = { code: 'precondition', field: 'groupId' };

describe('a published control stays in a group named in the default locale', () => {
	it.each(['console', 'agent', 'client'])(
		'a %s can neither move one into a group without that name, nor publish one there',
		async (kind) => {
			const { db, schema } = await opsModules();
			const staffId = await people.person();
			const actor =
				kind === 'console'
					? inConsole(staffId)
					: kind === 'agent'
						? await people.agentOf(staffId)
						: await client(staffId);
			const named = await newGroup(staffId, 'de', 'en');
			const unnamed = await newGroup(staffId, 'en');
			const shown = await newControl(staffId, named.id, true);
			const draft = await newControl(staffId, unnamed.id);

			expect(
				await caught(run('controls.update', actor, input(shown, { groupId: unnamed.id })))
			).toMatchObject(REFUSED);
			expect(
				await caught(run('controls.update', actor, input(draft, { published: true })))
			).toMatchObject(REFUSED);

			const stored = await db
				.select({ id: schema.control.id, groupId: schema.control.groupId })
				.from(schema.control)
				.where(eq(schema.control.published, true));
			expect(stored).toContainEqual({ id: shown.id, groupId: named.id });
			expect(stored.map((row) => row.id)).not.toContain(draft.id);
			const { listPublicControlGroups } = await import('../../src/lib/server/content/controls');
			const portal = await listPublicControlGroups(db, { locale: 'de', defaultLocale: 'de' });
			expect(JSON.stringify(portal)).toContain(shown.slug);
			if (kind === 'agent') {
				const { grantId } = (actor as Awaited<ReturnType<typeof people.agentOf>>).via;
				expect(
					await db.$count(schema.pendingAction, eq(schema.pendingAction.grantId, grantId))
				).toBe(0);
			}
		}
	);

	it('a draft may be moved there, and a published control there saved and withdrawn', async () => {
		const { db, schema } = await opsModules();
		const staffId = await people.person();
		const agent = await people.agentOf(staffId);
		const named = await newGroup(staffId, 'de');
		const unnamed = await newGroup(staffId, 'en');
		const draft = await newControl(staffId, named.id);
		const moved = await run<Control>(
			'controls.update',
			agent,
			input(draft, { groupId: unnamed.id })
		);
		expect(moved.groupId).toBe(unnamed.id);

		// As a change of DEFAULT_LOCALE leaves it.
		await db.update(schema.control).set({ published: true }).where(eq(schema.control.id, moved.id));
		const saved = await run<Control>(
			'controls.update',
			inConsole(staffId),
			input({ ...moved, published: true }, { status: 'in_progress' })
		);
		expect(saved.status).toBe('in_progress');
		const withdrawn = await run<Control>(
			'controls.update',
			inConsole(staffId),
			input(saved, { published: false })
		);
		expect(withdrawn.published).toBe(false);
	});

	it('a stale version is told first, and a group that is gone stays an invalid group', async () => {
		const staffId = await people.person();
		const named = await newGroup(staffId, 'de');
		const unnamed = await newGroup(staffId, 'en');
		const shown = await newControl(staffId, named.id, true);
		for (const actor of [inConsole(staffId), await people.agentOf(staffId)]) {
			expect(
				await caught(
					run(
						'controls.update',
						actor,
						input({ ...shown, updatedAt: '2020-01-01T00:00:00.000Z' }, { groupId: unnamed.id })
					)
				)
			).toMatchObject({ code: 'conflict', reason: 'stale' });
			expect(
				await caught(run('controls.update', actor, input(shown, { groupId: randomUUID() })))
			).toMatchObject({ code: 'invalid', field: 'groupId' });
		}
	});

	it('a confirmed publish fails once the group has lost the name', async () => {
		const { db, schema, confirmPendingAction } = await opsModules();
		const staffId = await people.person();
		const group = await newGroup(staffId, 'de', 'en');
		const draft = await newControl(staffId, group.id);
		const waiting = await caught<{ code: string; pendingActionId: string }>(
			run('controls.update', await people.agentOf(staffId), input(draft, { published: true }))
		);
		expect(waiting.code).toBe('confirmation_required');
		await run('control_groups.delete_translation', inConsole(staffId), {
			id: group.id,
			expectedUpdatedAt: group.updatedAt,
			locale: 'de'
		});

		expect(
			await confirmPendingAction(db, { id: waiting.pendingActionId, staffId, via: 'console' })
		).toMatchObject({ outcome: 'failed', error: REFUSED });
		const [row] = await db
			.select({ published: schema.control.published })
			.from(schema.control)
			.where(eq(schema.control.id, draft.id));
		expect(row!.published).toBe(false);
	});

	it.each(['save', 'setPublished'] as const)(
		'the control editor’s %s names the group field and why',
		async (action) => {
			const staffId = await people.person();
			const named = await newGroup(staffId, 'de');
			const unnamed = await newGroup(staffId, 'en');
			const control =
				action === 'save'
					? await newControl(staffId, named.id, true)
					: await newControl(staffId, unnamed.id);
			const { actions } =
				await import('../../src/routes/(admin)/admin/controls/[id=uuid]/+page.server');
			const form = new FormData();
			form.set('expectedUpdatedAt', control.updatedAt);
			if (action === 'save') {
				form.set('slug', control.slug);
				form.set('status', control.status);
				form.set('groupId', unnamed.id);
				form.append('_changed', 'groupId');
			} else {
				form.set('published', 'true');
			}
			const event = {
				...fakeRequestEvent({
					params: { id: control.id },
					locals: { staff: { id: staffId }, locale: 'de' } as never
				}),
				request: new Request('https://trust.example.com/', { method: 'POST', body: form })
			};
			expect(await actions[action]!(event as never)).toMatchObject({
				status: 409,
				data: { field: 'groupId', message: 'precondition' }
			});
		}
	);
});

describe('against a removal of the group’s name', () => {
	const APPLICATION = `group-names-${randomUUID().slice(0, 8)}`;
	const connections: { db: Db; close: () => Promise<void> }[] = [];

	beforeAll(() => {
		const url = new URL(process.env.TEST_DATABASE_URL!);
		url.searchParams.set('application_name', APPLICATION);
		for (let n = 0; n < 3; n++) connections.push(createDb(url.href));
	});
	afterAll(async () => {
		for (const { close } of connections) await close();
	});

	async function untilWaiting(count: number) {
		const deadline = Date.now() + 5_000;
		for (;;) {
			const [row] = await connections[2]!.db.execute<{ n: string }>(sql`
				SELECT count(*)::text AS n FROM pg_stat_activity
				WHERE wait_event_type = 'Lock' AND application_name = ${APPLICATION}`);
			if (Number(row!.n) >= count) return;
			if (Date.now() > deadline) throw new Error(`fewer than ${count} writes ever waited`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}

	/** Runs `first`, holds its transaction open until `second` waits for it, then commits. */
	async function overlap(
		first: (db: Db) => Promise<unknown>,
		second: (db: Db) => Promise<unknown>
	) {
		let blocked: Promise<PromiseSettledResult<unknown>[]> | undefined;
		await connections[0]!.db.transaction(async (raw) => {
			await first(raw as unknown as Db);
			blocked = Promise.allSettled([second(connections[1]!.db)]);
			await untilWaiting(1);
		});
		return (await blocked!)[0]!;
	}

	it.each(['publish', 'move'])(
		'a %s and the removal are decided one after the other',
		async (what) => {
			const staffId = await people.person();
			const prepare = async () => {
				const group = await newGroup(staffId, 'de', 'en');
				const home = what === 'publish' ? group : await newGroup(staffId, 'de');
				const control = await newControl(staffId, home.id, what === 'move');
				return {
					write: (db: Db) =>
						run(
							'controls.update',
							inConsole(staffId),
							input(control, { groupId: group.id, published: true }),
							db
						),
					remove: (db: Db) =>
						run(
							'control_groups.delete_translation',
							inConsole(staffId),
							{ id: group.id, expectedUpdatedAt: group.updatedAt, locale: 'de' },
							db
						)
				};
			};

			const one = await prepare();
			expect(await overlap(one.remove, one.write)).toMatchObject({
				status: 'rejected',
				reason: REFUSED
			});
			const two = await prepare();
			expect(await overlap(two.write, two.remove)).toMatchObject({
				status: 'rejected',
				reason: { code: 'precondition', field: 'locale' }
			});
		}
	);

	it('a publish and a reorder of its group never deadlock', async () => {
		const { schema } = await opsModules();
		const staffId = await people.person();
		const group = await newGroup(staffId, 'de');
		const first = await newControl(staffId, group.id);
		const second = await newControl(staffId, group.id);
		let release!: () => void;
		const released = new Promise<void>((resolve) => (release = resolve));
		let held!: () => void;
		const isHeld = new Promise<void>((resolve) => (held = resolve));
		const holder = connections[2]!.db.transaction(async (tx) => {
			await tx
				.select({ id: schema.control.id })
				.from(schema.control)
				.where(eq(schema.control.id, first.id))
				.for('update');
			held();
			await released;
		});
		await isHeld;
		const publish = run(
			'controls.update',
			inConsole(staffId),
			input(first, { published: true }),
			connections[0]!.db
		);
		await untilWaiting(1);
		const reorder = run(
			'controls.reorder',
			inConsole(staffId),
			{ groupId: group.id, ids: [second.id, first.id] },
			connections[1]!.db
		);
		await untilWaiting(2);
		release();
		const results = await Promise.allSettled([publish, reorder, holder]);
		expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
	});
});
