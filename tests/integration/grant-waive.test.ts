import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbModules } from '../helpers/ops';
import { fakeRequestEvent } from '../helpers/request-event';
import {
	gateGrantBehind,
	seedAgreement,
	seedDocument,
	seedGrantRequiringAgreement,
	SeededRows,
	seedStaff
} from '../setup/fixtures';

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
		STORAGE_DIR: await mkdtemp(join(tmpdir(), 'grant-waive-'))
	});
});

const LOCALES = ['de', 'en'];
const OPTIONS = { locales: LOCALES, baseUrl: 'https://trust.example.com', linkTtlMinutes: 15 };

const seeded = new SeededRows();
let staffId: string;

beforeAll(async () => {
	const { db } = await dbModules();
	staffId = await seedStaff(db);
});

afterAll(async () => {
	const { db, schema } = await dbModules();
	if (seeded.requesters.length > 0) {
		const people = await db
			.select({ email: schema.requester.email })
			.from(schema.requester)
			.where(inArray(schema.requester.id, seeded.requesters));
		await db.delete(schema.outboundEmail).where(
			inArray(
				schema.outboundEmail.to,
				people.map((person) => person.email)
			)
		);
	}
	await seeded.cleanUp(db);
	await db.delete(schema.staffUser).where(eq(schema.staffUser.id, staffId));
});

async function owing() {
	const { db } = await dbModules();
	return seedGrantRequiringAgreement(db, seeded, { locales: LOCALES });
}

async function waive(grantId: string, templateId: string, reason: string | null = null) {
	const { db } = await dbModules();
	const { waiveGrantAgreement } = await import('../../src/lib/server/nda/waive');
	return waiveGrantAgreement(db, grantId, { templateId, reason }, { staffId }, OPTIONS);
}

async function grantRow(grantId: string) {
	const { db, schema } = await dbModules();
	const [row] = await db
		.select({
			expiresAt: schema.accessGrant.expiresAt,
			acceptanceDueAt: schema.accessGrant.acceptanceDueAt,
			email: schema.requester.email
		})
		.from(schema.accessGrant)
		.innerJoin(schema.requester, eq(schema.requester.id, schema.accessGrant.requesterId))
		.where(eq(schema.accessGrant.id, grantId));
	return row!;
}

async function events(grantId: string, action: string) {
	const { db, schema } = await dbModules();
	return db
		.select({ meta: schema.auditEvent.meta, actorId: schema.auditEvent.actorId })
		.from(schema.auditEvent)
		.where(and(eq(schema.auditEvent.subjectId, grantId), eq(schema.auditEvent.action, action)));
}

async function mails(email: string) {
	const { db, schema } = await dbModules();
	return db
		.select({ template: schema.outboundEmail.template })
		.from(schema.outboundEmail)
		.where(eq(schema.outboundEmail.to, email));
}

describe('waiving an agreement on a live grant', () => {
	it('records the waiver, starts a grant that waited for nothing else, and tells its holder', async () => {
		const { db, schema } = await dbModules();
		const { grantId, templateId } = await owing();
		expect((await grantRow(grantId)).expiresAt).toBeNull();

		expect(await waive(grantId, templateId, 'Covered by the master agreement')).toBe('waived');

		const rows = await db
			.select()
			.from(schema.accessGrantNda)
			.where(eq(schema.accessGrantNda.grantId, grantId));
		expect(rows).toEqual([
			{
				grantId,
				ndaTemplateId: templateId,
				disposition: 'waived',
				decidedByStaffId: staffId,
				reason: 'Covered by the master agreement'
			}
		]);
		const grant = await grantRow(grantId);
		expect(grant.expiresAt).toBeInstanceOf(Date);
		expect(grant.acceptanceDueAt).toBeNull();
		expect(await events(grantId, 'access_grant.agreement_waived')).toEqual([
			{ meta: { templateId }, actorId: staffId }
		]);
		expect(await events(grantId, 'access_grant.activated')).toMatchObject([
			{ meta: { reason: 'no_agreement_needed', templateIds: [] } }
		]);
		expect(await mails(grant.email)).toEqual([{ template: 'access_started' }]);
	});

	it('is refused the second time, and records nothing more', async () => {
		const { grantId, templateId } = await owing();
		expect(await waive(grantId, templateId)).toBe('waived');

		expect(await waive(grantId, templateId, 'again')).toBe('not_owed');
		expect(await events(grantId, 'access_grant.agreement_waived')).toHaveLength(1);
		expect(await events(grantId, 'access_grant.activated')).toHaveLength(1);
	});

	it('leaves a grant waiting that owes another agreement', async () => {
		const { db } = await dbModules();
		const { grantId, templateId } = await owing();
		const other = await seedAgreement(db, {
			slug: `second-${randomUUID().slice(0, 8)}`,
			locales: LOCALES
		});
		seeded.templates.push(other.templateId);
		const gate = await gateGrantBehind(db, { grantId, templateId: other.templateId });
		seeded.groups.push(gate.groupId);
		seeded.documents.push(gate.documentId);
		seeded.categories.push(gate.categoryId);

		expect(await waive(grantId, templateId)).toBe('waived');
		const grant = await grantRow(grantId);
		expect(grant.expiresAt).toBeNull();
		expect(grant.acceptanceDueAt).toBeInstanceOf(Date);
		expect(await events(grantId, 'access_grant.activated')).toEqual([]);
		expect(await mails(grant.email)).toEqual([]);

		expect(await waive(grantId, other.templateId)).toBe('waived');
		expect((await grantRow(grantId)).expiresAt).toBeInstanceOf(Date);
	});

	it('waives an agreement nobody can sign, which is the way out of a blocked grant', async () => {
		const { db, schema } = await dbModules();
		const { grantId, templateId } = await owing();
		await db
			.update(schema.ndaTemplateVersion)
			.set({ retiredAt: new Date() })
			.where(eq(schema.ndaTemplateVersion.templateId, templateId));

		expect(await waive(grantId, templateId)).toBe('waived');
		expect((await grantRow(grantId)).expiresAt).toBeInstanceOf(Date);
	});

	describe('once the time to accept has passed', () => {
		async function lapsed() {
			const { db, schema } = await dbModules();
			const seededGrant = await owing();
			await db
				.update(schema.accessGrant)
				.set({ acceptanceDueAt: new Date(Date.now() - 60_000) })
				.where(eq(schema.accessGrant.id, seededGrant.grantId));
			return seededGrant;
		}

		it('is refused before the job has closed the grant, and starts nothing', async () => {
			const { grantId, templateId } = await lapsed();

			expect(await waive(grantId, templateId)).toBe('ended');
			const grant = await grantRow(grantId);
			expect(grant.expiresAt).toBeNull();
			expect(await events(grantId, 'access_grant.agreement_waived')).toEqual([]);
			expect(await mails(grant.email)).toEqual([]);
		});

		it('still frees a grant whose agreement nobody could have signed', async () => {
			const { db, schema } = await dbModules();
			const { grantId, templateId } = await lapsed();
			await db
				.update(schema.ndaTemplateVersion)
				.set({ retiredAt: new Date() })
				.where(eq(schema.ndaTemplateVersion.templateId, templateId));

			expect(await waive(grantId, templateId)).toBe('waived');
			expect((await grantRow(grantId)).expiresAt).toBeInstanceOf(Date);
		});
	});

	it('does not deadlock with an acceptance that starts the holder’s other grant', async () => {
		const { db, schema } = await dbModules();
		const { grantId, templateId } = await owing();
		const [owner] = await db
			.select({ requesterId: schema.accessGrant.requesterId })
			.from(schema.accessGrant)
			.where(eq(schema.accessGrant.id, grantId));
		const documentId = await seedDocument(db, { slug: `ready-${randomUUID()}`, tier: 'request' });
		seeded.documents.push(documentId);
		const [doc] = await db
			.select({ categoryId: schema.document.categoryId })
			.from(schema.document)
			.where(eq(schema.document.id, documentId));
		seeded.categories.push(doc!.categoryId);
		const [ready] = await db
			.insert(schema.accessGrant)
			.values({
				id: `00000000-${randomUUID().slice(9)}`,
				requesterId: owner!.requesterId,
				termDays: 30,
				acceptanceDueAt: new Date(Date.now() + 86_400_000)
			})
			.returning({ id: schema.accessGrant.id });
		seeded.grants.push(ready!.id);
		await db.insert(schema.accessGrantDocument).values({ grantId: ready!.id, documentId });

		let waiver!: ReturnType<typeof waive>;
		await db.transaction(async (tx) => {
			const lock = (id: string) =>
				tx
					.select({ id: schema.accessGrant.id })
					.from(schema.accessGrant)
					.where(eq(schema.accessGrant.id, id))
					.for('update');
			await lock(ready!.id);
			const [backend] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
			waiver = waive(grantId, templateId);
			waiver.catch(() => {});
			await expect
				.poll(
					async () =>
						(
							await db.execute(
								sql`SELECT 1 FROM pg_stat_activity WHERE ${backend!.pid}::int = ANY(pg_blocking_pids(pid))`
							)
						).length,
					{ timeout: 10_000 }
				)
				.toBe(1);
			await lock(grantId);
		});

		expect(await waiver).toBe('waived');
		const grants = await db
			.select({ expiresAt: schema.accessGrant.expiresAt })
			.from(schema.accessGrant)
			.where(inArray(schema.accessGrant.id, [ready!.id, grantId]));
		expect(grants).toEqual([{ expiresAt: expect.any(Date) }, { expiresAt: expect.any(Date) }]);
	});

	it('refuses an agreement the grant does not ask for', async () => {
		const { db } = await dbModules();
		const { grantId } = await owing();
		const other = await seedAgreement(db, {
			slug: `stray-${randomUUID().slice(0, 8)}`,
			locales: LOCALES
		});
		seeded.templates.push(other.templateId);

		expect(await waive(grantId, other.templateId)).toBe('not_owed');
		expect(await events(grantId, 'access_grant.agreement_waived')).toEqual([]);
	});

	it('refuses a revoked grant and an unknown one', async () => {
		const { db, schema } = await dbModules();
		const { grantId, templateId } = await owing();
		await db
			.update(schema.accessGrant)
			.set({ revokedAt: new Date() })
			.where(eq(schema.accessGrant.id, grantId));

		expect(await waive(grantId, templateId)).toBe('ended');
		expect(await waive(randomUUID(), templateId)).toBe('missing');
		expect(await events(grantId, 'access_grant.agreement_waived')).toEqual([]);
	});
});

describe('the grant page’s waive action', () => {
	async function post(grantId: string, fields: Record<string, string>) {
		const { actions } =
			await import('../../src/routes/(admin)/admin/grants/[id=uuid]/+page.server');
		const form = new FormData();
		for (const [name, value] of Object.entries(fields)) form.set(name, value);
		const event = fakeRequestEvent({
			params: { id: grantId },
			locals: { staff: { id: staffId } } as never
		});
		const request = new Request('https://trust.example.com/', { method: 'POST', body: form });
		return (actions.waive as (event: unknown) => Promise<unknown>)({ ...event, request });
	}

	it('waives, and answers 409 once there is nothing left to waive', async () => {
		const { grantId, templateId } = await owing();

		expect(await post(grantId, { templateId, reason: ' Group contract ' })).toEqual({
			waived: templateId
		});
		const { db, schema } = await dbModules();
		const [row] = await db
			.select({ reason: schema.accessGrantNda.reason })
			.from(schema.accessGrantNda)
			.where(eq(schema.accessGrantNda.grantId, grantId));
		expect(row!.reason).toBe('Group contract');

		expect(await post(grantId, { templateId })).toMatchObject({
			status: 409,
			data: { field: 'templateId', message: 'not_owed' }
		});
	});

	it('answers 400 for an id that is none, and 404 for a grant that is not there', async () => {
		const { grantId, templateId } = await owing();

		expect(await post(grantId, { templateId: 'nope' })).toMatchObject({
			status: 400,
			data: { field: 'templateId' }
		});
		await expect(post(randomUUID(), { templateId })).rejects.toMatchObject({ status: 404 });
		expect(await events(grantId, 'access_grant.agreement_waived')).toEqual([]);
	});
});
