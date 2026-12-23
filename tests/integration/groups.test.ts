import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGroup,
	document,
	documentCategory,
	ndaTemplate,
	ndaTemplateVersion
} from '../../src/lib/server/db/schema';
import {
	createGroup,
	deleteGroup,
	getGroup,
	groupGrantCounts,
	listGroups,
	setDocumentGroups,
	changeGroupMembers,
	lockGroupVersion,
	setGroupAgreement,
	setGroupTranslation
} from '../../src/lib/server/access/groups';
import { ScopeGroupInUse, setGrantGroups } from '../../src/lib/server/access/scope';
import { createTemplate } from '../../src/lib/server/nda/templates';
import { BY, seedDocument, seedGrant } from '../setup/fixtures';
import { useTestConfig } from '../helpers/config';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	useTestConfig();
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

// RESTRICT on `access_group.nda_template_id`: a group left here fails another file's cleanup.
afterAll(async () => {
	// Grants first: `access_grant_group.group_id` is RESTRICT.
	await db.delete(accessGrant);
	await db.delete(accessGroup);
	await db.delete(ndaTemplateVersion);
	await db.delete(ndaTemplate);
	await close();
});

describe('access groups', () => {
	beforeEach(async () => {
		await db.delete(document);
		await db.delete(documentCategory);
		await db.delete(accessGrant);
		await db.delete(accessGroup);
		await db.delete(ndaTemplateVersion);
		await db.delete(ndaTemplate);
	});

	it('creates a group and lists it with a zero document count', async () => {
		const id = await createGroup(db, { slug: 'customer-pack', position: 10 }, BY);

		const rows = await listGroups(db);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ id, slug: 'customer-pack', position: 10 });
		expect(rows[0]?.documentCount).toBe(0);
	});

	it('stores one name and description per locale', async () => {
		const id = await createGroup(db, { slug: 'customer-pack', position: 0 }, BY);
		await setGroupTranslation(db, id, 'en', {
			name: 'Customer pack',
			description: 'For customers'
		});
		await setGroupTranslation(db, id, 'de', { name: 'Kundenpaket', description: null });

		const detail = await getGroup(db, id);
		expect(detail?.names).toEqual({ en: 'Customer pack', de: 'Kundenpaket' });
		expect(detail?.descriptions).toEqual({ en: 'For customers' });
	});

	it('replaces a translation rather than duplicating it', async () => {
		const id = await createGroup(db, { slug: 'customer-pack', position: 0 }, BY);
		await setGroupTranslation(db, id, 'en', { name: 'First', description: null });
		await setGroupTranslation(db, id, 'en', { name: 'Second', description: null });

		const detail = await getGroup(db, id);
		expect(detail?.names).toEqual({ en: 'Second' });
	});

	it('replaces membership wholesale, so removing means posting a shorter list', async () => {
		const groupA = await createGroup(db, { slug: 'a', position: 0 }, BY);
		const groupB = await createGroup(db, { slug: 'b', position: 1 }, BY);
		const documentId = await seedDocument(db, { slug: 'soc2', tier: 'request' });

		await setDocumentGroups(db, documentId, [groupA, groupB]);
		expect((await getGroup(db, groupA))?.documentIds).toEqual([documentId]);
		expect((await getGroup(db, groupB))?.documentIds).toEqual([documentId]);

		await setDocumentGroups(db, documentId, [groupB]);
		expect((await getGroup(db, groupA))?.documentIds).toEqual([]);
		expect((await getGroup(db, groupB))?.documentIds).toEqual([documentId]);
	});

	it('counts members per group in the list', async () => {
		const id = await createGroup(db, { slug: 'customer-pack', position: 0 }, BY);
		const first = await seedDocument(db, { slug: 'soc2', tier: 'request' });
		const second = await seedDocument(db, { slug: 'pentest', tier: 'request' });
		await setDocumentGroups(db, first, [id]);
		await setDocumentGroups(db, second, [id]);

		const rows = await listGroups(db);
		expect(rows[0]?.documentCount).toBe(2);
	});

	it('drops membership and translations when the group is deleted', async () => {
		const id = await createGroup(db, { slug: 'customer-pack', position: 0 }, BY);
		const documentId = await seedDocument(db, { slug: 'soc2', tier: 'request' });
		await setGroupTranslation(db, id, 'en', { name: 'Customer pack', description: null });
		await setDocumentGroups(db, documentId, [id]);

		await deleteGroup(db, id, BY);

		expect(await getGroup(db, id)).toBeNull();
		expect(await listGroups(db)).toEqual([]);
	});

	it('keeps the document when a group it belongs to is deleted', async () => {
		const id = await createGroup(db, { slug: 'customer-pack', position: 0 }, BY);
		const documentId = await seedDocument(db, { slug: 'soc2', tier: 'request' });
		await setDocumentGroups(db, documentId, [id]);

		await deleteGroup(db, id, BY);

		const rows = await db.query.document.findMany();
		expect(rows.map((row) => row.id)).toContain(documentId);
	});

	it('counts every grant for the delete, and the running ones apart', async () => {
		const id = await createGroup(db, { slug: 'granted' }, BY);
		const past = new Date(Date.now() - 60_000);
		const running = await seedGrant(db);
		const revoked = await seedGrant(db);
		const ended = await seedGrant(db, { expiresAt: past });
		const waiting = await seedGrant(db, {
			expiresAt: null,
			acceptanceDueAt: new Date(Date.now() + 86_400_000)
		});
		await db.update(accessGrant).set({ revokedAt: past }).where(eq(accessGrant.id, revoked));
		for (const grant of [running, revoked, ended, waiting]) await setGrantGroups(db, grant, [id]);
		expect(await groupGrantCounts(db, id)).toEqual({ all: 4, running: 1 });

		const none = await createGroup(db, { slug: 'not-granted' }, BY);
		expect(await groupGrantCounts(db, none)).toEqual({ all: 0, running: 0 });
	});

	it('a group at the largest position does not stop a new one', async () => {
		await createGroup(db, { slug: 'last', position: 2_147_483_647 }, BY);
		await createGroup(db, { slug: 'new' }, BY);
		expect((await listGroups(db)).map((row) => row.slug)).toEqual(['last', 'new']);
	});

	it('orders by position, then slug', async () => {
		await createGroup(db, { slug: 'zulu', position: 0 }, BY);
		await createGroup(db, { slug: 'alpha', position: 0 }, BY);
		await createGroup(db, { slug: 'first', position: -1 }, BY);

		const rows = await listGroups(db);
		expect(rows.map((row) => row.slug)).toEqual(['first', 'alpha', 'zulu']);
	});

	it('adds and removes members from the group, moving only those, and their version, but not the date visitors see', async () => {
		const id = await createGroup(db, { slug: 'members', position: 0 }, BY);
		const kept = await seedDocument(db, { slug: 'kept', tier: 'request' });
		const gone = await seedDocument(db, { slug: 'gone', tier: 'request' });
		const joins = await seedDocument(db, { slug: 'joins', tier: 'request' });
		await setDocumentGroups(db, kept, [id]);
		await setDocumentGroups(db, gone, [id]);
		const past = new Date('2026-01-01T00:00:00Z');
		await db
			.update(document)
			.set({ updatedAt: past, contentChangedAt: past })
			.where(eq(document.id, joins));

		expect(await changeGroupMembers(db, id, [joins, kept], [gone])).toEqual({
			added: [joins],
			removed: [gone]
		});
		expect((await getGroup(db, id))?.documentIds.sort()).toEqual([kept, joins].sort());
		const [after] = await db
			.select({ updatedAt: document.updatedAt, contentChangedAt: document.contentChangedAt })
			.from(document)
			.where(eq(document.id, joins));
		expect(after!.updatedAt.getTime()).toBeGreaterThan(past.getTime());
		expect(after!.contentChangedAt).toEqual(past);
	});

	it('checks the version its editor loaded', async () => {
		const id = await createGroup(db, { slug: 'versioned', position: 0 }, BY);
		const loaded = (await getGroup(db, id))!.updatedAt.toISOString();
		expect(await db.transaction((tx) => lockGroupVersion(tx, id, loaded))).toBe('ok');
		await setGroupAgreement(db, id, null);
		expect(await db.transaction((tx) => lockGroupVersion(tx, id, loaded))).toBe('stale');
	});

	it('refuses to delete a template a group still names', async () => {
		const templateId = await createTemplate(db, { slug: 'partner' });
		const groupId = await createGroup(db, { slug: 'partners', position: 0 }, BY);
		await setGroupAgreement(db, groupId, templateId);

		// Drizzle wraps the driver error in `cause`.
		await expect(
			db.delete(ndaTemplate).where(eq(ndaTemplate.id, templateId))
		).rejects.toMatchObject({
			cause: { message: expect.stringContaining('foreign key constraint') }
		});
	});

	it('carries the chosen agreement back out of the group', async () => {
		const templateId = await createTemplate(db, { slug: 'reseller' });
		const groupId = await createGroup(db, { slug: 'resellers', position: 0 }, BY);
		await setGroupAgreement(db, groupId, templateId);

		expect((await getGroup(db, groupId))?.ndaTemplateId).toBe(templateId);
	});

	it('lets an operator clear the agreement again', async () => {
		const templateId = await createTemplate(db, { slug: 'temporary' });
		const groupId = await createGroup(db, { slug: 'temp', position: 0 }, BY);
		await setGroupAgreement(db, groupId, templateId);
		await setGroupAgreement(db, groupId, null);

		expect((await getGroup(db, groupId))?.ndaTemplateId).toBeNull();
	});

	it('refuses to delete a group a live grant still names', async () => {
		const groupId = await createGroup(db, { slug: 'in-use-pack', position: 0 }, BY);
		const grantId = await seedGrant(db);
		await setGrantGroups(db, grantId, [groupId]);

		await expect(deleteGroup(db, groupId, BY)).rejects.toBeInstanceOf(ScopeGroupInUse);
	});
});
