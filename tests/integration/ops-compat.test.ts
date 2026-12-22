import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, like } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient, deleteApiClients } from '../helpers/api-client';
import { PNG_1PX } from '../helpers/images';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedStaff } from '../setup/fixtures';

/**
 * What an older client may still send after an upgrade, and what a call must
 * not claim: a field left out changes nothing, a request stored before the
 * upgrade is refused where it no longer means what it did, and a call that
 * moves nothing records nothing.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-compat-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const { getOperation } = await import('../../src/lib/server/ops/registry');
	await import('../../src/lib/server/ops/index');
	const { runOperation } = await import('../../src/lib/server/ops/run');
	const pending = await import('../../src/lib/server/ops/pending');
	const groups = await import('../../src/lib/server/access/groups');
	return { db: getDb(), schema, getOperation, runOperation, pending, groups };
}

const mark = `compat-${randomUUID().slice(0, 8)}`;
const slug = () => `${mark}-${randomUUID().slice(0, 6)}`;
let staffId: string;
let grantId: string;
let clientId: string;
let service: { principalId: string; credentialId: string };

beforeAll(async () => {
	const { db, schema } = await modules();
	staffId = await seedStaff(db);
	await db.update(schema.staffUser).set({ role: 'admin' }).where(eq(schema.staffUser.id, staffId));
	const [client] = await db
		.insert(schema.oauthClient)
		.values({
			clientIdUrl: `https://${mark}.example/client.json`,
			host: 'agent.example',
			metadata: {},
			fetchedAt: new Date(),
			cacheUntil: new Date()
		})
		.returning({ id: schema.oauthClient.id });
	clientId = client!.id;
	const [grant] = await db
		.insert(schema.oauthGrant)
		.values({
			staffUserId: staffId,
			clientId,
			clientHost: 'agent.example',
			resource: 'https://trust.example.com/mcp',
			consentedRole: 'admin'
		})
		.returning({ id: schema.oauthGrant.id });
	grantId = grant!.id;
	service = await createApiClient(db, { staffId, scopes: ['content:read', 'content:write'] });
});

afterAll(async () => {
	const { db, schema } = await modules();
	const drop = (table: PgTable) =>
		db.delete(table).where(like((table as typeof schema.control).slug, `${mark}%`));
	for (const table of [
		schema.updatePost,
		schema.subprocessor,
		schema.control,
		schema.answer,
		schema.document,
		schema.certification,
		schema.postureStatement,
		schema.controlGroup,
		schema.answerCategory,
		schema.documentCategory,
		schema.accessGroup
	]) {
		await drop(table);
	}
	await db.delete(schema.pendingAction).where(eq(schema.pendingAction.grantId, grantId));
	await db.delete(schema.oauthGrant).where(eq(schema.oauthGrant.id, grantId));
	await db.delete(schema.oauthClient).where(eq(schema.oauthClient.id, clientId));
	await deleteApiClients(db, [service.principalId]);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

const inConsole = () => ({ kind: 'staff' as const, staffId, via: { kind: 'console' as const } });
const agent = () => ({
	kind: 'staff' as const,
	staffId,
	via: { kind: 'oauth' as const, grantId, clientHost: 'agent.example' }
});
const principal = () => ({
	kind: 'service' as const,
	principalId: service.principalId,
	credentialId: service.credentialId,
	tokenScopes: ['content:read' as const, 'content:write' as const]
});

type Row = Record<string, unknown> & { id: string; slug: string; updatedAt: string };
type Actor = ReturnType<typeof inConsole | typeof agent | typeof principal>;

async function run<T = Row>(name: string, input: unknown, actor: Actor = inConsole()) {
	const { getOperation, runOperation } = await modules();
	return (await runOperation(getOperation(name)!, actor, input, { locale: 'en' })) as T;
}

const caught = (promise: Promise<unknown>) =>
	promise.then(
		() => expect.unreachable('expected a refusal'),
		(error: unknown) => error as { code: string; pendingActionId?: string }
	);

const eventCount = async (action: string, subjectId?: string) => {
	const { db, schema } = await modules();
	return db.$count(
		schema.auditEvent,
		and(
			eq(schema.auditEvent.action, action),
			subjectId ? eq(schema.auditEvent.subjectId, subjectId) : undefined
		)
	);
};

const DE = (fields: Record<string, string>) => ({ de: fields });
const newGroup = () =>
	run('control_groups.create', { slug: slug(), translations: DE({ name: 'G' }) });
const newControl = (groupId: string) =>
	run('controls.create', { slug: slug(), groupId, translations: DE({ title: 'T' }) });
const newSubprocessor = () =>
	run('subprocessors.create', {
		slug: slug(),
		name: 'Hoster',
		legalEntity: 'Hoster GmbH',
		country: 'DE',
		region: 'EU',
		domain: 'hoster.example'
	});

it('a control moved to another group goes last there, and one that stays keeps its place', async () => {
	const [from, to] = [await newGroup(), await newGroup()];
	const moved = await newControl(from.id);
	const there = [await newControl(to.id), await newControl(to.id), await newControl(to.id)];
	const orderIn = async (groupId: string) =>
		(await run<Row[]>('controls.list', {}))
			.filter((row) => row.groupId === groupId)
			.map((row) => row.id);
	const update = (row: Row, groupId: string, status: string) =>
		run('controls.update', {
			id: row.id,
			expectedUpdatedAt: row.updatedAt,
			slug: row.slug,
			groupId,
			status,
			published: false,
			evidence: []
		});

	await update(moved, to.id, 'planned');
	expect(await orderIn(to.id)).toEqual([...there.map((row) => row.id), moved.id]);
	await update(there[0]!, to.id, 'in_progress');
	expect(await orderIn(to.id)).toEqual([...there.map((row) => row.id), moved.id]);
});

describe('a field this version added, left out by an older client', () => {
	const old = (row: Row) => ({
		id: row.id,
		expectedUpdatedAt: row.updatedAt,
		slug: row.slug,
		name: 'Hoster AG',
		legalEntity: 'Hoster AG',
		country: 'DE',
		region: 'EU',
		published: false,
		hostingProvider: null,
		dpaUrl: null,
		startedAt: null,
		endedAt: null,
		// Sent by a client written for the version before, and ignored.
		position: 3
	});

	it('subprocessors.update keeps the domain, clears it on null, and logs what stands', async () => {
		const { db, schema } = await modules();
		const row = await newSubprocessor();
		const kept = await run('subprocessors.update', old(row));
		expect(kept).toMatchObject({ name: 'Hoster AG', domain: 'hoster.example' });
		const [event] = await db
			.select({ meta: schema.auditEvent.meta })
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.subjectId, row.id),
					eq(schema.auditEvent.action, 'subprocessor.updated')
				)
			);
		expect(event!.meta).toMatchObject({ domain: 'hoster.example' });

		expect(await run('subprocessors.update', { ...old(kept), domain: null })).toMatchObject({
			domain: null
		});
	});

	it('subprocessors.update: leaving it out is no other change beside a publish', async () => {
		const row = await newSubprocessor();
		const input = { ...old(row), name: 'Hoster', legalEntity: 'Hoster GmbH', published: true };
		expect(await caught(run('subprocessors.update', input, agent()))).toMatchObject({
			code: 'confirmation_required'
		});
	});

	it('updates.update keeps the announced subprocessors, and refuses the field it replaced', async () => {
		const sub = await newSubprocessor();
		const post = await run('updates.create', { slug: slug(), kind: 'advisory' });
		const base = (row: Row) => ({
			id: row.id,
			expectedUpdatedAt: row.updatedAt,
			slug: row.slug,
			kind: 'advisory',
			publishedAt: null
		});
		const links = [{ id: sub.id, direction: 'removed' }];
		const linked = await run('updates.update', { ...base(post), subprocessors: links });
		const kept = await run('updates.update', base(linked));
		expect(kept.subprocessors).toEqual(links);

		// Dropped, it would be answered "saved" with the links it meant to set.
		expect(
			await caught(run('updates.update', { ...base(kept), subprocessorIds: [sub.id] }))
		).toMatchObject({ code: 'invalid', field: 'subprocessorIds' });
		// An agent's call is refused the same way, before any mode is decided.
		expect(
			await caught(run('updates.update', { ...base(kept), subprocessorIds: [sub.id] }, agent()))
		).toMatchObject({ code: 'invalid', field: 'subprocessorIds' });

		// Dating it is still a change by itself with the links left out.
		const dated = { ...base(kept), publishedAt: '2030-01-01T00:00:00Z' };
		expect(await caught(run('updates.update', dated, agent()))).toMatchObject({
			code: 'confirmation_required'
		});
	});
});

describe('a request an agent left waiting before the upgrade', () => {
	/** Asks to publish a control, then makes the stored input an older version's. */
	async function waiting(change: Record<string, unknown>) {
		const { db, schema } = await modules();
		const control = await newControl((await newGroup()).id);
		const input = {
			id: control.id,
			expectedUpdatedAt: control.updatedAt,
			slug: control.slug,
			groupId: control.groupId,
			status: 'planned',
			published: true,
			evidence: []
		};
		const { pendingActionId } = await caught(run('controls.update', input, agent()));
		await db
			.update(schema.pendingAction)
			.set({ input: { ...input, ...change } })
			.where(eq(schema.pendingAction.id, pendingActionId!));
		return { control, id: pendingActionId! };
	}
	const confirm = async (id: string) => {
		const { db, pending } = await modules();
		return pending.confirmPendingAction(db, { id, staffId, via: 'console' });
	};

	it.each([
		['carries a field that is gone', { position: 4 }],
		['no longer parses', { status: 'retired_status' }]
	])('is refused as outdated when it %s, and records no confirmation', async (_what, change) => {
		const { control, id } = await waiting(change);
		expect(await confirm(id)).toMatchObject({
			outcome: 'failed',
			error: { code: 'precondition', reason: 'outdated' }
		});
		expect(await run('controls.get', { id: control.id })).toMatchObject({ published: false });
		expect(await eventCount('pending_action.confirmed', id)).toBe(0);
		expect(await eventCount('control.published', control.id)).toBe(0);
	});

	it('is refused as outdated when it carries the replaced subprocessorIds', async () => {
		const { db, schema } = await modules();
		const post = await run('updates.create', { slug: slug(), kind: 'advisory' });
		const input = {
			id: post.id,
			expectedUpdatedAt: post.updatedAt,
			slug: post.slug,
			kind: 'advisory',
			publishedAt: '2030-01-01T00:00:00Z'
		};
		const { pendingActionId } = await caught(run('updates.update', input, agent()));
		await db
			.update(schema.pendingAction)
			.set({ input: { ...input, subprocessorIds: [randomUUID()] } })
			.where(eq(schema.pendingAction.id, pendingActionId!));
		const { pending } = await modules();
		expect(
			await pending.confirmPendingAction(db, { id: pendingActionId!, staffId, via: 'console' })
		).toMatchObject({ outcome: 'failed', error: { code: 'precondition', reason: 'outdated' } });
		expect(await eventCount('pending_action.confirmed', pendingActionId!)).toBe(0);
	});

	it('goes through when nothing in it changed', async () => {
		const { control, id } = await waiting({});
		expect(await confirm(id)).toMatchObject({ outcome: 'confirmed' });
		expect(await run('controls.get', { id: control.id })).toMatchObject({ published: true });
	});

	it('is worded for the person on the Agents page', async () => {
		const { id } = await waiting({ position: 4 });
		const { actions } = await import('../../src/routes/(admin)/admin/agents/+page.server');
		const form = new FormData();
		form.set('pendingId', id);
		const event = {
			...fakeRequestEvent({
				params: {},
				locals: { staff: { id: staffId, role: 'admin' }, locale: 'en' } as never
			}),
			request: new Request('https://trust.example.com/', { method: 'POST', body: form })
		};
		expect(await (actions.confirm as (event: unknown) => Promise<unknown>)(event)).toMatchObject({
			status: 409,
			data: { message: 'outdated' }
		});
	});
});

it('only the console may say a logo was fetched from the vendor', async () => {
	const { db, schema } = await modules();
	const claimed = async (actor: Actor) => {
		const row = await newSubprocessor();
		await run(
			'subprocessors.set_logo',
			{
				id: row.id,
				expectedUpdatedAt: row.updatedAt,
				logo: { contentBase64: Buffer.from(PNG_1PX).toString('base64'), source: 'fetched' }
			},
			actor
		);
		const [stored] = await db
			.select({ source: schema.subprocessor.logoSource })
			.from(schema.subprocessor)
			.where(eq(schema.subprocessor.id, row.id));
		const [event] = await db
			.select({ meta: schema.auditEvent.meta })
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.subjectId, row.id),
					inArray(schema.auditEvent.action, ['subprocessor.logo_set'])
				)
			);
		return [stored!.source, (event!.meta as { source: string }).source];
	};
	expect(await claimed(agent())).toEqual(['uploaded', 'uploaded']);
	expect(await claimed(principal())).toEqual(['uploaded', 'uploaded']);
	expect(await claimed(inConsole())).toEqual(['fetched', 'fetched']);
});

describe('a reorder to the order that stands', () => {
	const ids = (rows: Row[]) => rows.map((row) => row.id);
	const listed = async (plural: string) => ids(await run<Row[]>(`${plural}.list`, {}));
	const category = (plural: string) =>
		run(`${plural}.create`, { slug: slug(), translations: DE({ name: 'K' }) });

	const REORDERS: [string, string, () => Promise<Record<string, unknown>>][] = [
		[
			'controls',
			'control',
			async () => {
				const groupId = (await newGroup()).id;
				return { groupId, ids: [(await newControl(groupId)).id, (await newControl(groupId)).id] };
			}
		],
		[
			'answers',
			'answer',
			async () => {
				const categoryId = (await category('answer_categories')).id;
				const one = () => run('answers.create', { slug: slug(), categoryId, tier: 'public' });
				return { categoryId, ids: [(await one()).id, (await one()).id] };
			}
		],
		[
			'documents',
			'document',
			async () => {
				const categoryId = (await category('document_categories')).id;
				const one = () => run('documents.create', { slug: slug(), categoryId, tier: 'public' });
				return { categoryId, ids: [(await one()).id, (await one()).id] };
			}
		],
		[
			'certifications',
			'certification',
			async () => {
				await run('certifications.create', { slug: slug(), framework: 'ISO', issuer: null });
				return { ids: await listed('certifications') };
			}
		],
		[
			'subprocessors',
			'subprocessor',
			async () => {
				await newSubprocessor();
				return { ids: await listed('subprocessors') };
			}
		],
		[
			'posture',
			'posture',
			async () => {
				await run('posture.create', { slug: slug() });
				const rows = await run<Row[]>('posture.list', {});
				return {
					shown: ids(rows.filter((row) => row.published)),
					hidden: ids(rows.filter((row) => !row.published))
				};
			}
		],
		...(
			[
				['control_groups', 'control_group'],
				['answer_categories', 'answer_category'],
				['document_categories', 'document_category']
			] as const
		).map(([plural, type]): [string, string, () => Promise<Record<string, unknown>>] => [
			plural,
			type,
			async () => {
				await category(plural);
				return { ids: await listed(plural) };
			}
		])
	];

	it.each(REORDERS)(
		'%s.reorder records nothing and moves no version',
		async (plural, type, make) => {
			const input = await make();
			const before = await run<Row[]>(`${plural}.list`, {});
			const events = await eventCount(`${type}.reordered`);
			await run(`${plural}.reorder`, input);
			expect(await eventCount(`${type}.reordered`)).toBe(events);
			expect(await run(`${plural}.list`, {})).toEqual(before);
		}
	);

	it('the document groups page does the same', async () => {
		const { db, groups } = await modules();
		await groups.createGroup(db, { slug: slug() });
		const { actions } = await import('../../src/routes/(admin)/admin/groups/+page.server');
		const form = new FormData();
		for (const group of await groups.listGroups(db)) form.append('id', group.id);
		const event = {
			...fakeRequestEvent({
				params: {},
				locals: { staff: { id: staffId }, locale: 'de' } as never
			}),
			request: new Request('https://trust.example.com/', { method: 'POST', body: form })
		};
		const events = await eventCount('access_group.reordered');
		expect(await (actions.reorder as (event: unknown) => Promise<unknown>)(event)).toEqual({
			saved: true
		});
		expect(await eventCount('access_group.reordered')).toBe(events);
	});
});
