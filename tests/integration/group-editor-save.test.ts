import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fakeRequestEvent } from '../helpers/request-event';
import { BY, SeededRows, seedStaff } from '../setup/fixtures';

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'group-editor-'))
	});
});

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	const groups = await import('../../src/lib/server/access/groups');
	const documents = await import('../../src/lib/server/content/documents');
	return { db: getDb(), schema, groups, documents };
}

const seeded = new SeededRows();
const groupIds: string[] = [];
let staffId: string;
let categoryId: string;

beforeAll(async () => {
	const { db, documents } = await modules();
	staffId = await seedStaff(db, 'admin');
	categoryId = await documents.createCategory(db, { slug: `group-save-${randomUUID()}` });
	seeded.categories.push(categoryId);
});

afterAll(async () => {
	const { db, schema } = await modules();
	for (const id of groupIds)
		await db.delete(schema.accessGroup).where(eq(schema.accessGroup.id, id));
	await seeded.cleanUp(db);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

async function loadedPage() {
	const { db, groups, documents } = await modules();
	const groupId = await groups.createGroup(db, { slug: `save-${randomUUID()}` }, BY);
	groupIds.push(groupId);
	const kept = await documents.createDocument(db, { slug: `kept-${randomUUID()}`, categoryId });
	const gone = await documents.createDocument(db, { slug: `gone-${randomUUID()}`, categoryId });
	const { updatedAt } = (await groups.getGroup(db, groupId))!;
	const name = `Bericht ${gone.slice(0, 8)}`;
	await documents.deleteDocument(db, {
		id: gone,
		actor: { type: 'staff', id: staffId },
		ip: undefined,
		name
	});
	return { goneName: name, groupId, kept, gone, version: updatedAt.toISOString() };
}

async function save(
	groupId: string,
	version: string,
	members: string[],
	changed = 'members',
	texts: Record<string, string> = {}
) {
	const { actions } = await import('../../src/routes/(admin)/admin/groups/[id=uuid]/+page.server');
	const form = new FormData();
	form.set('expectedUpdatedAt', version);
	form.set('_changed', changed);
	for (const id of members) form.append('members', id);
	for (const [field, text] of Object.entries(texts)) form.set(field, text);
	const event = fakeRequestEvent({
		params: { id: groupId },
		locals: { staff: { id: staffId }, locale: 'de' } as never
	});
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	return (actions.save as (event: unknown) => Promise<unknown>)({ ...event, request });
}

async function create(names: Record<string, string>) {
	const { actions } = await import('../../src/routes/(admin)/admin/groups/+page.server');
	const form = new FormData();
	for (const [locale, name] of Object.entries(names)) form.set(`name.${locale}`, name);
	const event = fakeRequestEvent({
		params: {},
		locals: { staff: { id: staffId }, locale: 'de' } as never
	});
	const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
	return (actions.create as (event: unknown) => Promise<unknown>)({ ...event, request });
}

async function memberEvents(groupId: string) {
	const { db, schema } = await modules();
	return db
		.select({ meta: schema.auditEvent.meta })
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.action, 'access_group.members.updated'),
				eq(schema.auditEvent.subjectId, groupId)
			)
		);
}

it('adding only a document deleted meanwhile changes and records nothing', async () => {
	const { db, groups } = await modules();
	const { groupId, gone, goneName, version } = await loadedPage();

	expect(await save(groupId, version, [gone])).toEqual({
		saved: true,
		gone: [goneName]
	});

	const group = (await groups.getGroup(db, groupId))!;
	expect(group.documentIds).toEqual([]);
	expect(group.updatedAt.toISOString()).toBe(version);
	expect(await memberEvents(groupId)).toEqual([]);
});

it('adding a deleted document and one that exists adds, and records, only that one', async () => {
	const { db, groups } = await modules();
	const { groupId, kept, gone, goneName, version } = await loadedPage();

	expect(await save(groupId, version, [gone, kept])).toEqual({
		saved: true,
		gone: [goneName]
	});

	expect((await groups.getGroup(db, groupId))!.documentIds).toEqual([kept]);
	const [event, ...more] = await memberEvents(groupId);
	expect(event!.meta).toMatchObject({ added: [kept], removed: [] });
	expect(more).toEqual([]);
});

it('a member deleted meanwhile is named too, though the members were not touched', async () => {
	const { db, groups, documents } = await modules();
	const { groupId, kept } = await loadedPage();
	const member = await documents.createDocument(db, { slug: `member-${randomUUID()}`, categoryId });
	await groups.changeGroupMembers(db, groupId, [kept, member], []);
	const version = (await groups.getGroup(db, groupId))!.updatedAt.toISOString();
	await documents.deleteDocument(db, {
		id: member,
		actor: { type: 'staff', id: staffId },
		ip: undefined
	});

	expect(await save(groupId, version, [kept, member], 'agreementId')).toEqual({
		saved: true,
		gone: [null]
	});
	expect((await groups.getGroup(db, groupId))!.documentIds).toEqual([kept]);
});

it('a save with every document still there names none', async () => {
	const { groupId, kept, version } = await loadedPage();
	expect(await save(groupId, version, [kept])).toEqual({ saved: true, gone: [] });
});

it('refuses a text past its bound on its field and language, and counts a line break once', async () => {
	const { db, groups } = await modules();
	const { groupId, version } = await loadedPage();
	const name = { 'name.de': 'Paket' };

	expect(
		await save(groupId, version, [], 'description.de', {
			...name,
			'description.de': 'x'.repeat(20_001)
		})
	).toMatchObject({
		status: 400,
		data: { field: 'description', locale: 'de', message: 'too-long' }
	});

	// 20,000 as the page counts them; a browser sends each line break as two.
	const text = 'Zeile\n'.repeat(3_333) + 'xx';
	expect(text).toHaveLength(20_000);
	expect(
		await save(groupId, version, [], 'description.de', {
			...name,
			'description.de': text.replaceAll('\n', '\r\n')
		})
	).toMatchObject({ saved: true });
	expect((await groups.getGroup(db, groupId))!.descriptions.de).toBe(text);
});

it('the log names a group as it is called after each change', async () => {
	const { db, schema, groups } = await modules();
	const { subjectHistory } = await import('../../src/lib/server/audit/subject-names');
	const suffix = randomUUID().slice(0, 8);
	await expect(create({ de: `Interessenten ${suffix}` })).rejects.toMatchObject({ status: 303 });
	const [row] = await db
		.select({ id: schema.accessGroup.id })
		.from(schema.accessGroup)
		.where(eq(schema.accessGroup.slug, `interessenten-${suffix}`));
	const groupId = row!.id;
	groupIds.push(groupId);
	const { kept } = await loadedPage();
	const version = async () => (await groups.getGroup(db, groupId))!.updatedAt.toISOString();

	await save(groupId, await version(), [], 'name.de', { 'name.de': `Kunden ${suffix}` });
	await save(groupId, await version(), [kept]);

	expect(
		(await subjectHistory(db, 'access_group', groupId)).map(({ action, sentence }) => [
			action,
			sentence.includes(`Kunden ${suffix}`),
			sentence.includes(`Interessenten ${suffix}`)
		])
	).toEqual([
		['access_group.members.updated', true, false],
		['access_group.translation.updated', true, false],
		['access_group.created', false, true]
	]);
	expect((await memberEvents(groupId))[0]!.meta).toMatchObject({
		name: `Kunden ${suffix}`,
		slug: `interessenten-${suffix}`
	});
});

it('a group without a name in the reader’s language is listed by another one', async () => {
	const { db, groups } = await modules();
	const groupId = await groups.createGroup(db, { slug: `only-${randomUUID()}` }, BY);
	groupIds.push(groupId);
	await groups.setGroupTranslation(db, groupId, 'de', { name: 'Nur deutsch', description: null });
	expect((await groups.groupNames(db, 'en'))[groupId]).toBe('Nur deutsch');
});

it('a name without a Latin letter or digit is refused on the address', async () => {
	expect(await create({ de: '§' })).toMatchObject({
		status: 400,
		data: { field: 'slug', values: { 'name.de': '§' } }
	});
});

it('records only the languages whose text differs, and nothing where none does', async () => {
	const { db, schema, groups } = await modules();
	const { groupId, version } = await loadedPage();
	const textEvents = () =>
		db
			.select({ meta: schema.auditEvent.meta })
			.from(schema.auditEvent)
			.where(
				and(
					eq(schema.auditEvent.action, 'access_group.translation.updated'),
					eq(schema.auditEvent.subjectId, groupId)
				)
			);
	const versionNow = async () => (await groups.getGroup(db, groupId))!.updatedAt.toISOString();
	const texts = { 'name.de': 'Kunden', 'name.en': 'Customers', 'description.en': 'One\nTwo' };

	await save(groupId, version, [], 'name.de', texts);
	const written = await versionNow();
	expect(written).not.toBe(version);

	await save(groupId, written, [], 'name.de', texts);
	expect(await versionNow()).toBe(written);
	expect(await textEvents()).toHaveLength(1);

	await save(groupId, written, [], 'name.en', { ...texts, 'name.en': 'Clients' });
	expect(
		(await textEvents()).map((event) => (event.meta as { locales: string[] }).locales)
	).toEqual(expect.arrayContaining([['de', 'en'], ['en']]));
});

it('a name no address can be made from is refused beside the names, with what was typed', async () => {
	expect(await create({ de: '!!!' })).toMatchObject({
		status: 400,
		data: { field: 'slug', values: { 'name.de': '!!!' } }
	});
});

it('a save that names no field of the page still answers for the version it was made from', async () => {
	const { groupId } = await loadedPage();
	expect(await save(groupId, new Date(0).toISOString(), [], 'other')).toMatchObject({
		status: 409,
		data: { message: 'stale' }
	});
});
