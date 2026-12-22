import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inArray } from 'drizzle-orm';
import { schema, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessRequest,
	requester,
	servicePrincipal,
	staffUser
} from '../../src/lib/server/db/schema';
import { auditHistory, resolveAuditNames } from '../../src/lib/server/audit/subject-names';
import { purgeRequester } from '../../src/lib/server/purge';
import type { AuditEventRow } from '../../src/lib/server/audit';

let sql: postgres.Sql;
let db: Db;

let logged: string[] = [];

const staffId = randomUUID();
const requesterId = randomUUID();
const requestId = randomUUID();
const principalId = randomUUID();
const grantId = randomUUID();

// Its own requester for the erasure case: a purge cannot be undone, and cases run in any order.
const erasedRequesterId = randomUUID();
const erasedRequestId = randomUUID();
const erasedGrantId = randomUUID();

const storage = { delete: async () => {} } as unknown as Parameters<
	typeof purgeRequester
>[1]['storage'];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	sql = postgres(url, { max: 2 });
	db = drizzle(sql, { schema, logger: { logQuery: (query) => logged.push(query) } });

	await db.insert(staffUser).values({
		id: staffId,
		oidcSub: `sub-${staffId}`,
		email: 'l.reiter@matchory.com',
		name: 'L. Reiter',
		role: 'admin'
	});

	await db.insert(servicePrincipal).values({
		id: principalId,
		clientId: `tcp_${principalId}`,
		name: 'CRM sync',
		scopes: ['content:read'],
		createdByStaffId: staffId
	});

	await db.insert(requester).values({
		id: requesterId,
		email: 'holder@zollern.example',
		name: 'S. Oyelaran',
		company: 'Zollern',
		companyDomain: 'zollern.example',
		locale: 'en'
	});

	await db.insert(accessRequest).values({ id: requestId, requesterId, status: 'approved' });

	// `access_grant_inert_check` requires `expiresAt` or `acceptanceDueAt`.
	await db.insert(accessGrant).values({
		id: grantId,
		requesterId,
		requestId,
		termDays: 90,
		expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)
	});

	await db.insert(requester).values({
		id: erasedRequesterId,
		email: 'erased@zollern.example',
		name: 'To Be Erased',
		company: 'Zollern',
		companyDomain: 'zollern.example',
		locale: 'en'
	});

	await db
		.insert(accessRequest)
		.values({ id: erasedRequestId, requesterId: erasedRequesterId, status: 'approved' });

	await db.insert(accessGrant).values({
		id: erasedGrantId,
		requesterId: erasedRequesterId,
		requestId: erasedRequestId,
		termDays: 90,
		expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)
	});
});

afterAll(async () => {
	await db.delete(accessGrant).where(inArray(accessGrant.id, [grantId, erasedGrantId]));
	await db.delete(accessRequest).where(inArray(accessRequest.id, [requestId, erasedRequestId]));
	await db.delete(requester).where(inArray(requester.id, [requesterId, erasedRequesterId]));
	await db.delete(servicePrincipal).where(inArray(servicePrincipal.id, [principalId]));
	await db.delete(staffUser).where(inArray(staffUser.id, [staffId]));
	await sql.end();
});

function row(over: Partial<AuditEventRow>): AuditEventRow {
	return {
		id: randomUUID(),
		seq: 1n,
		at: new Date(),
		action: 'access_grant.revoked',
		actorType: 'staff',
		actorId: staffId,
		subjectType: 'access_grant',
		subjectId: grantId,
		ip: null,
		ua: null,
		requestId: null,
		meta: null,
		...over
	} as AuditEventRow;
}

async function statementsDuring(work: () => Promise<unknown>): Promise<string[]> {
	logged = [];
	await work();
	return logged;
}

describe('resolveAuditNames', () => {
	it('names a staff actor and a grant holder in one resolution', async () => {
		const names = await resolveAuditNames(db, [row({})]);

		expect(names[`staff:${staffId}`]).toEqual({ label: 'l.reiter@matchory.com', erased: false });
		expect(names[`access_grant:${grantId}`]).toEqual({
			label: 'holder@zollern.example',
			erased: false
		});
	});

	it('names a service actor by its principal', async () => {
		const names = await resolveAuditNames(db, [
			row({ actorType: 'service', actorId: principalId })
		]);

		expect(names[`service_principal:${principalId}`]).toEqual({
			label: 'CRM sync',
			erased: false
		});
	});

	it('resolves a request through to the requester who made it', async () => {
		const names = await resolveAuditNames(db, [
			row({
				action: 'access_request.approved',
				subjectType: 'access_request',
				subjectId: requestId
			})
		]);

		expect(names[`access_request:${requestId}`]).toEqual({
			label: 'holder@zollern.example',
			erased: false
		});
	});

	it('issues no query at all when every name is already in the event', async () => {
		const statements = await statementsDuring(() =>
			resolveAuditNames(db, [
				row({
					action: 'access_rule.created',
					actorType: 'system',
					actorId: null,
					subjectType: 'access_rule',
					subjectId: randomUUID(),
					meta: { pattern: '*.acme.example' }
				})
			])
		);

		expect(statements).toEqual([]);
	});

	it('resolves a hundred rows in a bounded number of queries', async () => {
		const hundred = Array.from({ length: 100 }, (_, index) =>
			index % 2 === 0
				? row({})
				: row({
						action: 'access_request.approved',
						subjectType: 'access_request',
						subjectId: requestId
					})
		);

		const statements = await statementsDuring(() => resolveAuditNames(db, hundred));

		// Exact, so it also fails if the logger stops capturing.
		expect(statements.length).toBe(3);
	});

	it('reports an erased requester as erased and never returns the blanked address', async () => {
		await purgeRequester(db, {
			requesterId: erasedRequesterId,
			staffUserId: staffId,
			ip: null,
			storage
		});

		const names = await resolveAuditNames(db, [
			row({ subjectId: erasedGrantId }),
			row({
				action: 'access_request.approved',
				subjectType: 'access_request',
				subjectId: erasedRequestId
			})
		]);

		expect(names[`access_grant:${erasedGrantId}`]).toEqual({ label: null, erased: true });
		expect(names[`access_request:${erasedRequestId}`]).toEqual({ label: null, erased: true });

		expect(JSON.stringify(names)).not.toContain('@invalid');
	});
});

describe('auditHistory', () => {
	it('carries the sentence and nothing personal', async () => {
		const [entry] = await auditHistory(db, [
			row({ ip: '203.0.113.7', ua: 'Mozilla/5.0 (fixture)' })
		]);

		expect(Object.keys(entry!).sort()).toEqual(['action', 'at', 'id', 'sentence']);
		expect(entry!.sentence).toContain('holder@zollern.example');
	});
});
