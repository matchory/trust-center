import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PageServerLoad as AccessLoad } from '../../src/routes/(portal)/access/$types';
import { fakeRequestEvent } from '../helpers/request-event';
import { seedGrantRequiringAgreement, SeededRows } from '../setup/fixtures';

/**
 * The two pages that show what a grant owes now, through their loads: the
 * requester's own list, which also starts a grant that owes nothing any more,
 * and the console's view of the grant.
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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'owed-pages-'))
	});
});

const seeded = new SeededRows();

async function modules() {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const schema = await import('../../src/lib/server/db/schema');
	return { db: getDb(), schema };
}

afterAll(async () => {
	const { db } = await modules();
	await seeded.cleanUp(db);
});

async function world() {
	const { db, schema } = await modules();
	const { grantId, templateId } = await seedGrantRequiringAgreement(db, seeded, {
		locales: ['de', 'en']
	});
	const [row] = await db
		.select()
		.from(schema.accessGrant)
		.where(eq(schema.accessGrant.id, grantId));
	const [group] = await db
		.select()
		.from(schema.accessGroup)
		.where(eq(schema.accessGroup.ndaTemplateId, templateId));
	return { grantId, templateId, requesterId: row!.requesterId, groupId: group!.id };
}

async function ask(groupId: string, ndaTemplateId: string | null) {
	const { db } = await modules();
	const { updateGroup } = await import('../../src/lib/server/access/groups');
	await updateGroup(db, groupId, {
		slug: `pages-${randomUUID().slice(0, 8)}`,
		position: 0,
		ndaTemplateId
	});
}

async function openDocuments(requesterId: string) {
	const { load } = await import('../../src/routes/(portal)/access/+page.server');
	const event = fakeRequestEvent({
		params: {},
		locals: { locale: 'en', requester: { id: requesterId } } as never
	});
	const data = await load({
		...event,
		url: new URL('https://trust.example.com/en/access')
	} as unknown as Parameters<AccessLoad>[0]);
	if (!data) throw new Error('the load returned nothing');
	return data;
}

async function openGrant(grantId: string) {
	const { load } = await import('../../src/routes/(admin)/admin/grants/[id=uuid]/+page.server');
	const data = await load({ params: { id: grantId }, locals: { locale: 'en' } } as never);
	if (!data) throw new Error('the load returned nothing');
	return data;
}

async function grantRow(grantId: string) {
	const { db, schema } = await modules();
	const [row] = await db
		.select()
		.from(schema.accessGrant)
		.where(eq(schema.accessGrant.id, grantId));
	return row!;
}

async function activations(grantId: string) {
	const { db, schema } = await modules();
	return db
		.select({ id: schema.auditEvent.id })
		.from(schema.auditEvent)
		.where(
			and(
				eq(schema.auditEvent.subjectId, grantId),
				eq(schema.auditEvent.action, 'access_grant.activated')
			)
		);
}

describe('opening "Your documents"', () => {
	it('changes nothing while an agreement is owed', async () => {
		const { grantId, requesterId } = await world();
		const before = await grantRow(grantId);

		const data = await openDocuments(requesterId);
		expect(data.documents).toEqual([]);
		expect(data.waiting).toHaveLength(1);
		expect(await grantRow(grantId)).toEqual(before);
		expect(await activations(grantId)).toHaveLength(0);
	});

	it('starts a grant that owes nothing any more, once', async () => {
		const { grantId, requesterId, groupId } = await world();
		await ask(groupId, null);

		const data = await openDocuments(requesterId);
		expect(data.documents).toHaveLength(1);
		expect(data.waiting).toEqual([]);
		const started = await grantRow(grantId);
		expect(started.expiresAt).not.toBeNull();

		await openDocuments(requesterId);
		await openDocuments(requesterId);
		expect(await grantRow(grantId)).toEqual(started);
		expect(await activations(grantId)).toHaveLength(1);
	});

	it('lists a document an active grant lost to a new agreement as waiting', async () => {
		const { requesterId, groupId, templateId } = await world();
		await ask(groupId, null);
		await openDocuments(requesterId);
		await ask(groupId, templateId);

		const data = await openDocuments(requesterId);
		expect(data.documents).toEqual([]);
		expect(data.waiting).toHaveLength(1);
		expect(data.outstanding.map((row: { templateId: string }) => row.templateId)).toEqual([
			templateId
		]);
	});
});

describe('an agreement nobody can accept', () => {
	for (const active of [true, false]) {
		it(`leaves nothing to do on "Your documents", ${active ? 'mid-term' : 'before the term'}`, async () => {
			const { db } = await modules();
			const { retireVersion } = await import('../../src/lib/server/nda/templates');
			const { schema } = await modules();
			const { requesterId, groupId, templateId } = await world();
			if (active) {
				await ask(groupId, null);
				await openDocuments(requesterId);
				await ask(groupId, templateId);
			}
			const [version] = await db
				.select({ id: schema.ndaTemplateVersion.id })
				.from(schema.ndaTemplateVersion)
				.where(eq(schema.ndaTemplateVersion.templateId, templateId));
			await retireVersion(db, templateId, version!.id);

			const data = await openDocuments(requesterId);
			expect(data.outstanding).toEqual([]);
			expect(data.waiting).toEqual([]);
			expect(data.unavailable).toHaveLength(1);
		});
	}
});

describe('the console’s view of a grant', () => {
	it('shows what it asks for now beside what was decided', async () => {
		const { grantId, groupId, templateId } = await world();
		expect((await openGrant(grantId)).current).toMatchObject({
			deliverable: 1,
			unresolvable: 0,
			owed: [{ templateId, accepted: false, signable: true }]
		});

		await ask(groupId, null);
		const moved = await openGrant(grantId);
		expect(moved.current).toMatchObject({ deliverable: 1, owed: [] });
		expect(moved.requirements.map((row: { templateId: string }) => row.templateId)).toEqual([
			templateId
		]);
	});

	it('asks for nothing once the grant is revoked', async () => {
		const { db, schema } = await modules();
		const { grantId } = await world();
		await db
			.update(schema.accessGrant)
			.set({ revokedAt: new Date() })
			.where(eq(schema.accessGrant.id, grantId));
		expect((await openGrant(grantId)).current).toBeNull();
	});
});
