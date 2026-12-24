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
import { BY, seedStaff } from '../setup/fixtures';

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-order-'))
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

const mark = `order-${randomUUID().slice(0, 8)}`;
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
			evidence: [],
			ownerStaffId: null,
			reviewIntervalDays: null
		});

	await update(moved, to.id, 'planned');
	expect(await orderIn(to.id)).toEqual([...there.map((row) => row.id), moved.id]);
	await update(there[0]!, to.id, 'in_progress');
	expect(await orderIn(to.id)).toEqual([...there.map((row) => row.id), moved.id]);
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
		await groups.createGroup(db, { slug: slug() }, BY);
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
