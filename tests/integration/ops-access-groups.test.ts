import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Scope } from '../../src/lib/scopes';
import { createApiClient, deleteApiClients } from '../helpers/api-client';
import { caught, inConsole, opsModules, trackPeople, type Actor } from '../helpers/ops';
import { SeededRows, seedDocument, seedGrant } from '../setup/fixtures';

const people = trackPeople();
const seeded = new SeededRows();
const groupIds: string[] = [];
const templateIds: string[] = [];
const grantIds: string[] = [];
const clientIds: string[] = [];

let admin: string;
let agent: Actor;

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'ops-access-groups-'))
	});
	admin = await people.person('admin');
	agent = await people.agentOf(admin);
});

afterAll(async () => {
	const { db, schema } = await opsModules();
	if (grantIds.length > 0) {
		await db.delete(schema.accessGrant).where(inArray(schema.accessGrant.id, grantIds));
	}
	if (groupIds.length > 0) {
		await db.delete(schema.accessGroup).where(inArray(schema.accessGroup.id, groupIds));
	}
	if (templateIds.length > 0) {
		await db.delete(schema.ndaTemplate).where(inArray(schema.ndaTemplate.id, templateIds));
	}
	await seeded.cleanUp(db);
	await deleteApiClients(db, clientIds);
	await people.release();
});

type Group = {
	id: string;
	slug: string;
	position: number;
	names: Record<string, string>;
	descriptions: Record<string, string>;
	agreementId: string | null;
	documentCount: number;
	documentIds: string[];
	updatedAt: string;
};

async function run<T = Group>(name: string, actor: unknown, input: unknown): Promise<T> {
	const { getOperation, runOperation } = await opsModules();
	const op = getOperation(name);
	if (!op) throw new Error(`no operation ${name}`);
	return runOperation(op, actor as Actor, input, { locale: 'en' }) as Promise<T>;
}

const get = (id: string) => run('access_groups.get', inConsole(admin), { id });

async function newGroup(name = `Kunden ${randomUUID().slice(0, 8)}`): Promise<Group> {
	const group = await run('access_groups.create', inConsole(admin), {
		translations: { de: { name } }
	});
	groupIds.push(group.id);
	return group;
}

type Status = 'draft' | 'published' | 'archived';
type Tier = 'public' | 'request' | 'nda';

async function newDocument(status: Status = 'published', tier: Tier = 'request', title?: string) {
	const { db, schema } = await opsModules();
	const id = await seedDocument(db, { slug: `group-doc-${randomUUID().slice(0, 8)}`, tier });
	seeded.documents.push(id);
	await db.update(schema.document).set({ status }).where(eq(schema.document.id, id));
	await db.delete(schema.documentTranslation).where(eq(schema.documentTranslation.documentId, id));
	if (title) {
		await db
			.insert(schema.documentTranslation)
			.values({ documentId: id, locale: 'de', title, summary: null });
	}
	return id;
}

async function newAgreement(name: string) {
	const { db, schema } = await opsModules();
	const [row] = await db
		.insert(schema.ndaTemplate)
		.values({ slug: `group-nda-${randomUUID().slice(0, 8)}` })
		.returning({ id: schema.ndaTemplate.id });
	templateIds.push(row!.id);
	await db
		.insert(schema.ndaTemplateTranslation)
		.values({ templateId: row!.id, locale: 'de', name });
	return row!.id;
}

const change = (actor: unknown, group: Group, lists: { add?: string[]; remove?: string[] }) =>
	run('access_groups.change_documents', actor, {
		id: group.id,
		expectedUpdatedAt: group.updatedAt,
		add: [],
		remove: [],
		...lists
	});

const events = async (id: string) => {
	const { db, schema } = await opsModules();
	return db
		.select()
		.from(schema.auditEvent)
		.where(eq(schema.auditEvent.subjectId, id))
		.orderBy(asc(schema.auditEvent.seq));
};

async function waiting(promise: Promise<unknown>) {
	const { db, schema, confirmPendingAction } = await opsModules();
	const refusal = await caught<{ code: string; pendingActionId: string }>(promise);
	expect(refusal).toMatchObject({ code: 'confirmation_required' });
	const [row] = await db
		.select()
		.from(schema.pendingAction)
		.where(eq(schema.pendingAction.id, refusal.pendingActionId));
	return {
		row: row!,
		sentences: [row!.description, (row!.descriptions as Record<string, string>).de],
		confirm: () =>
			confirmPendingAction(db, { id: refusal.pendingActionId, staffId: admin, via: 'console' })
	};
}

const pendingCount = async () => {
	const { db, schema } = await opsModules();
	return db.$count(schema.pendingAction, inArray(schema.pendingAction.grantId, people.grants));
};

/** `waits`, `done`, or the code it was refused with. */
const outcome = (promise: Promise<unknown>) =>
	promise.then(
		() => 'done',
		(error: { code?: string }) => (error.code === 'confirmation_required' ? 'waits' : error.code)
	);

async function client(...scopes: Scope[]) {
	const { db } = await opsModules();
	const made = await createApiClient(db, { staffId: admin, scopes });
	clientIds.push(made.principalId);
	return {
		kind: 'service' as const,
		principalId: made.principalId,
		credentialId: made.credentialId,
		tokenScopes: scopes
	};
}

describe('reading and creating', () => {
	it('creates after every other, names the slug, and records who asked', async () => {
		const first = await newGroup();
		const suffix = randomUUID().slice(0, 8);
		const group = await run('access_groups.create', agent, {
			translations: { de: { name: `Partner ${suffix}`, description: 'Für Partner' } }
		});
		groupIds.push(group.id);

		expect(group).toEqual({
			id: group.id,
			slug: `partner-${suffix}`,
			position: first.position + 1,
			names: { de: `Partner ${suffix}` },
			descriptions: { de: 'Für Partner' },
			agreementId: null,
			documentCount: 0,
			documentIds: [],
			updatedAt: group.updatedAt
		});
		const [event, ...more] = await events(group.id);
		expect(event).toMatchObject({
			action: 'access_group.created',
			actorType: 'staff',
			actorId: admin,
			actorClientHost: 'agent.example',
			meta: { name: `Partner ${suffix}`, slug: `partner-${suffix}` }
		});
		expect(more).toEqual([]);
	});

	it('needs a name in the default language', async () => {
		expect(
			await caught(
				run('access_groups.create', agent, { slug: 'x', translations: { en: { name: 'Only' } } })
			)
		).toMatchObject({ code: 'invalid', field: 'name', locale: 'de' });
	});

	it('says nothing of the grants that include a group', async () => {
		const { db, schema } = await opsModules();
		const group = await newGroup();
		const grantId = await seedGrant(db);
		grantIds.push(grantId);
		const before = await get(group.id);
		await db.insert(schema.accessGrantGroup).values({ grantId, groupId: group.id });

		expect(await get(group.id)).toEqual(before);
		const [listed] = (await run<Group[]>('access_groups.list', agent, {})).filter(
			({ id }) => id === group.id
		);
		expect(Object.keys(listed!).sort()).toEqual([
			'agreementId',
			'documentCount',
			'id',
			'names',
			'position',
			'slug',
			'updatedAt'
		]);
	});

	it('an approver reads the groups and changes none', async () => {
		const approver = inConsole(await people.person());
		const group = await newGroup();
		expect(await run('access_groups.get', approver, { id: group.id })).toMatchObject({
			id: group.id
		});
		for (const [name, input] of [
			['create', { translations: { de: { name: 'Nein' } } }],
			['update', { id: group.id, expectedUpdatedAt: group.updatedAt, agreementId: null }],
			[
				'set_translations',
				{ id: group.id, expectedUpdatedAt: group.updatedAt, translations: { de: { name: 'N' } } }
			],
			['delete_translation', { id: group.id, expectedUpdatedAt: group.updatedAt, locale: 'de' }],
			[
				'change_documents',
				{ id: group.id, expectedUpdatedAt: group.updatedAt, add: [], remove: [] }
			],
			['reorder', { ids: [group.id] }],
			['delete', { id: group.id }]
		] as const) {
			expect(await caught(run(`access_groups.${name}`, approver, input)), name).toMatchObject({
				code: 'forbidden'
			});
		}
	});
});

describe('texts', () => {
	it("are the agent's to write and remove, whatever the group holds", async () => {
		const group = await newGroup();
		await change(inConsole(admin), group, { add: [await newDocument()] });
		const written = await run('access_groups.set_translations', agent, {
			id: group.id,
			expectedUpdatedAt: (await get(group.id)).updatedAt,
			translations: { en: { name: 'Customers' } }
		});
		expect(written.names).toEqual({ ...group.names, en: 'Customers' });
		const removed = await run('access_groups.delete_translation', agent, {
			id: group.id,
			expectedUpdatedAt: written.updatedAt,
			locale: 'en'
		});
		expect(removed.names).toEqual(group.names);
		expect((await events(group.id)).map(({ action }) => action)).toEqual([
			'access_group.created',
			'access_group.members.updated',
			'access_group.translation.updated',
			'access_group.translation_removed'
		]);
	});

	it('the name in the default language cannot be removed', async () => {
		const group = await newGroup();
		expect(
			await caught(
				run('access_groups.delete_translation', inConsole(admin), {
					id: group.id,
					expectedUpdatedAt: group.updatedAt,
					locale: 'de'
				})
			)
		).toMatchObject({ code: 'precondition', field: 'locale', locale: 'de' });
	});
});

describe('the agreement of a group', () => {
	const update = (actor: unknown, group: Group, agreementId: string | null) =>
		run('access_groups.update', actor, {
			id: group.id,
			expectedUpdatedAt: group.updatedAt,
			agreementId
		});

	it('waits for the person when an agent changes it, on an empty group too', async () => {
		const group = await newGroup('Vertrieb');
		const agreementId = await newAgreement('NDA Partner');
		const { sentences, confirm } = await waiting(update(agent, group, agreementId));
		expect(sentences).toEqual([
			'Change the agreement of the document group “Vertrieb” from none to “NDA Partner”',
			'Vereinbarung der Dokumentgruppe „Vertrieb“ von keine auf „NDA Partner“ ändern'
		]);
		expect((await get(group.id)).agreementId).toBeNull();

		expect(await confirm()).toMatchObject({ outcome: 'confirmed' });
		expect((await get(group.id)).agreementId).toBe(agreementId);
		const last = (await events(group.id)).at(-1)!;
		expect(last).toMatchObject({
			action: 'access_group.updated',
			meta: { name: 'Vertrieb', slug: group.slug, ndaTemplateId: agreementId }
		});
	});

	it('the one it has already changes nothing and does not wait', async () => {
		const group = await newGroup();
		expect(await update(agent, group, null)).toEqual(await get(group.id));
		expect(await events(group.id)).toHaveLength(1);
	});

	it('one that does not exist is refused at once', async () => {
		const group = await newGroup();
		const before = await pendingCount();
		for (const actor of [agent, inConsole(admin)]) {
			expect(await caught(update(actor, group, randomUUID()))).toMatchObject({
				code: 'invalid',
				field: 'agreementId'
			});
		}
		expect(await pendingCount()).toBe(before);
	});

	it('a group renamed meanwhile makes the request stale', async () => {
		const group = await newGroup();
		const { confirm } = await waiting(update(agent, group, await newAgreement('NDA')));
		await run('access_groups.set_translations', agent, {
			id: group.id,
			expectedUpdatedAt: group.updatedAt,
			translations: { de: { name: 'Anders' } }
		});
		expect(await confirm()).toMatchObject({ outcome: 'failed' });
		expect((await get(group.id)).agreementId).toBeNull();
	});
});

describe('the documents of a group', () => {
	const COMBINATIONS = (['draft', 'published', 'archived'] as const).flatMap((status) =>
		(['public', 'request', 'nda'] as const).map((tier) => [status, tier] as const)
	);

	it.each(COMBINATIONS)(
		'a %s document in tier %s joins and leaves on the same terms from either side',
		async (status, tier) => {
			const expected = status === 'published' && tier !== 'public' ? 'waits' : 'done';
			const setGroups = async (documentId: string, ids: string[]) => {
				const row = await run<Record<string, unknown>>('documents.get', agent, { id: documentId });
				return run('documents.update', agent, {
					id: documentId,
					expectedUpdatedAt: row.updatedAt,
					slug: row.slug,
					categoryId: row.categoryId,
					tier: row.tier,
					groupIds: ids,
					ownerStaffId: row.ownerStaffId,
					reviewIntervalDays: row.reviewIntervalDays
				});
			};
			const group = await newGroup();
			const joins = await newDocument(status, tier);
			expect(await outcome(setGroups(joins, [group.id]))).toBe(expected);
			const other = await newDocument(status, tier);
			expect(await outcome(change(agent, group, { add: [other] }))).toBe(expected);

			const held = await newGroup();
			const member = await newDocument(status, tier);
			const full = await change(inConsole(admin), held, { add: [member] });
			expect(await outcome(change(agent, full, { remove: [member] }))).toBe(expected);
			if (expected === 'done') return;
			expect(await outcome(setGroups(member, []))).toBe(expected);
			expect((await get(held.id)).documentIds).toEqual([member]);
		}
	);

	it('the sentence names every document that moves, and the agreement they come under', async () => {
		const group = await newGroup('Kundenpaket');
		const leaves = await newDocument('draft', 'request', 'Entwurf');
		const held = await change(inConsole(admin), group, { add: [leaves] });
		const withAgreement = await run('access_groups.update', inConsole(admin), {
			id: group.id,
			expectedUpdatedAt: held.updatedAt,
			agreementId: await newAgreement('NDA Kunden')
		});
		const joins = await newDocument('published', 'nda', 'Pentest');

		const { sentences, confirm } = await waiting(
			change(agent, withAgreement, { add: [joins], remove: [leaves] })
		);
		expect(sentences).toEqual([
			'Change the documents of the document group “Kundenpaket”: add “Pentest”; remove “Entwurf”; its agreement: “NDA Kunden”',
			'Dokumente der Dokumentgruppe „Kundenpaket“ ändern: „Pentest“ aufnehmen; „Entwurf“ entfernen; Vereinbarung der Gruppe: „NDA Kunden“'
		]);
		expect(await confirm()).toMatchObject({ outcome: 'confirmed' });
		expect((await get(group.id)).documentIds).toEqual([joins]);
		expect((await events(group.id)).at(-1)).toMatchObject({
			action: 'access_group.members.updated',
			meta: { name: 'Kundenpaket', slug: group.slug, added: [joins], removed: [leaves] }
		});
	});

	it('a document that changed meanwhile makes the request stale, and the other way round', async () => {
		const group = await newGroup();
		const id = await newDocument();
		const joining = await waiting(change(agent, group, { add: [id] }));
		const { updatedAt } = await run('documents.get', agent, { id });
		const archiving = await waiting(
			run('documents.set_status', agent, { id, expectedUpdatedAt: updatedAt, status: 'archived' })
		);

		expect(await joining.confirm()).toMatchObject({ outcome: 'confirmed' });
		expect(await archiving.confirm()).toMatchObject({ outcome: 'failed' });

		const other = await newGroup();
		const again = await waiting(change(agent, other, { add: [id] }));
		await run('documents.set_translations', inConsole(admin), {
			id,
			expectedUpdatedAt: (await run('documents.get', agent, { id })).updatedAt,
			translations: { de: { title: 'Neu' } }
		});
		expect(await again.confirm()).toMatchObject({ outcome: 'failed' });
		expect((await get(other.id)).documentIds).toEqual([]);
	});

	it('a confirmed request moves only what its sentence named', async () => {
		const { db } = await opsModules();
		const { setDocumentGroups } = await import('../../src/lib/server/access/groups');
		const [member, stranger, joins] = [
			await newDocument(),
			await newDocument(),
			await newDocument('published', 'request', 'Neu dabei')
		];
		const group = await newGroup('Genau');
		const held = await change(inConsole(admin), group, { add: [member] });
		const { sentences, confirm } = await waiting(
			change(agent, held, { add: [member, joins], remove: [stranger] })
		);
		expect(sentences[0]).toBe(
			'Change the documents of the document group “Genau”: add “Neu dabei”'
		);
		await setDocumentGroups(db, member, []);
		await setDocumentGroups(db, stranger, [group.id]);

		expect(await confirm()).toMatchObject({ outcome: 'confirmed' });
		expect((await get(group.id)).documentIds.sort()).toEqual([stranger, joins].sort());
	});

	it('refuses a document that does not exist, or is on both lists, and asks nobody', async () => {
		const group = await newGroup();
		const id = await newDocument();
		const before = await pendingCount();
		expect(await caught(change(agent, group, { add: [id, randomUUID()] }))).toMatchObject({
			code: 'invalid',
			field: 'add'
		});
		expect(await caught(change(agent, group, { add: [id], remove: [id] }))).toMatchObject({
			code: 'invalid',
			field: 'remove'
		});
		expect(await pendingCount()).toBe(before);
	});

	it('a call that changes nothing does not wait, moves no version and records nothing', async () => {
		const group = await newGroup();
		const id = await newDocument();
		const held = await change(inConsole(admin), group, { add: [id] });
		expect(await change(agent, held, { add: [id], remove: [await newDocument()] })).toEqual(held);
		expect(await events(group.id)).toHaveLength(2);
	});
});

describe('deleting a group', () => {
	const remove = (actor: unknown, id: string) => run('access_groups.delete', actor, { id });

	it('waits while it holds a published document that is not public', async () => {
		const empty = await newGroup();
		expect(await remove(agent, empty.id)).toEqual({ deleted: true });

		const unread = await newGroup();
		await change(inConsole(admin), unread, {
			add: [await newDocument('draft'), await newDocument('published', 'public')]
		});
		expect(await outcome(remove(agent, unread.id))).toBe('done');

		const group = await newGroup('Alt');
		await change(inConsole(admin), group, {
			add: [await newDocument('published', 'request', 'SOC 2')]
		});
		const { sentences, confirm } = await waiting(remove(agent, group.id));
		expect(sentences).toEqual([
			'Delete the document group “Alt”, which holds “SOC 2”',
			'Dokumentgruppe „Alt“ löschen, die „SOC 2“ enthält'
		]);
		expect(await confirm()).toMatchObject({ outcome: 'confirmed' });
		expect((await events(group.id)).at(-1)).toMatchObject({
			action: 'access_group.deleted',
			meta: { name: 'Alt', slug: group.slug, documentCount: 1 }
		});
	});

	it('is stale once a document has joined it on its own page', async () => {
		const { db } = await opsModules();
		const { setDocumentGroups } = await import('../../src/lib/server/access/groups');
		const group = await newGroup();
		await change(inConsole(admin), group, { add: [await newDocument()] });
		const { confirm } = await waiting(remove(agent, group.id));
		await setDocumentGroups(db, await newDocument(), [group.id]);

		expect(await confirm()).toMatchObject({ outcome: 'failed' });
		expect((await get(group.id)).documentCount).toBe(2);
	});

	it('is refused at once while a grant includes it, and answers not found for none', async () => {
		const { db, schema } = await opsModules();
		const group = await newGroup();
		await change(inConsole(admin), group, { add: [await newDocument()] });
		const grantId = await seedGrant(db);
		grantIds.push(grantId);
		await db.insert(schema.accessGrantGroup).values({ grantId, groupId: group.id });
		const before = await pendingCount();

		for (const actor of [agent, inConsole(admin)]) {
			expect(await caught(remove(actor, group.id))).toMatchObject({
				code: 'precondition',
				field: 'id'
			});
			expect(await caught(remove(actor, randomUUID()))).toMatchObject({ code: 'not_found' });
		}
		expect(await pendingCount()).toBe(before);
	});
});

describe('an API client', () => {
	it('needs content:publish for what waits for a person, and content:write for the rest', async () => {
		const editor = await client('content:read', 'content:write');
		const publisher = await client('content:read', 'content:write', 'content:publish');
		const group = await run('access_groups.create', editor, {
			slug: `client-${randomUUID().slice(0, 8)}`,
			translations: { de: { name: 'Vom Client' } }
		});
		groupIds.push(group.id);
		expect((await events(group.id))[0]).toMatchObject({
			actorType: 'service',
			actorId: editor.principalId
		});
		const drafted = await change(editor, group, { add: [await newDocument('draft')] });

		const live = await newDocument();
		const agreementId = await newAgreement('NDA');
		const strong = { code: 'forbidden', scope: 'content:publish' };
		expect(await caught(change(editor, drafted, { add: [live] }))).toMatchObject(strong);
		const setAgreement = (actor: unknown, updatedAt: string) =>
			run('access_groups.update', actor, {
				id: group.id,
				expectedUpdatedAt: updatedAt,
				agreementId
			});
		expect(await caught(setAgreement(editor, drafted.updatedAt))).toMatchObject(strong);

		const full = await change(publisher, drafted, { add: [live] });
		expect(await caught(run('access_groups.delete', editor, { id: group.id }))).toMatchObject(
			strong
		);
		expect(await setAgreement(publisher, full.updatedAt)).toMatchObject({ agreementId });
		expect(await run('access_groups.delete', publisher, { id: group.id })).toEqual({
			deleted: true
		});
	});
});

describe('the order', () => {
	it('is every group once, and a stale order is a conflict', async () => {
		await newGroup();
		await newGroup();
		const ids = (await run<Group[]>('access_groups.list', agent, {})).map(({ id }) => id);
		const turned = ids.toReversed();
		const after = await run<Group[]>('access_groups.reorder', agent, {
			ids: turned,
			expectedOrder: ids
		});
		expect(after.map(({ id }) => id)).toEqual(turned);
		expect(
			await caught(run('access_groups.reorder', agent, { ids, expectedOrder: ids }))
		).toMatchObject({ code: 'conflict', field: 'expectedOrder' });
		expect(await caught(run('access_groups.reorder', agent, { ids: ids.slice(1) }))).toMatchObject({
			code: 'precondition',
			field: 'ids'
		});
	});
});

it('no change of a group holds up a document that joins it in its own editor', async () => {
	const { db, schema, getOperation, runOperation } = await opsModules();
	const { setDocumentGroups } = await import('../../src/lib/server/access/groups');
	const agreementId = await newAgreement('NDA');
	for (const [name, input] of [
		['set_translations', { translations: { en: { name: 'Locked' } } }],
		['delete_translation', { locale: 'en' }],
		['update', { agreementId }],
		['change_documents', { add: [await newDocument()], remove: [] }]
	] as const) {
		const made = await newGroup();
		const group = await run('access_groups.set_translations', inConsole(admin), {
			id: made.id,
			expectedUpdatedAt: made.updatedAt,
			translations: { en: { name: 'Group' } }
		});
		const joins = await newDocument();
		await db.transaction(async (holding) => {
			await runOperation(
				getOperation(`access_groups.${name}`)!,
				inConsole(admin),
				{ id: group.id, expectedUpdatedAt: group.updatedAt, ...input },
				{ db: holding as never, locale: 'en' }
			);
			await db.transaction(async (tx) => {
				await tx.execute(sql`SET LOCAL lock_timeout = '1s'`);
				await setDocumentGroups(tx as never, joins, [group.id]);
			});
		});
		expect(
			await db.$count(
				schema.documentGroup,
				and(eq(schema.documentGroup.groupId, group.id), eq(schema.documentGroup.documentId, joins))
			),
			name
		).toBe(1);
	}
});
