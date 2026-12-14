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

/**
 * The resolver that supplies what §10 forbids the ledger to carry, against a
 * real database — the erasure branch especially, which cannot be unit-tested
 * because `purgeRequester` is what produces the state it branches on.
 *
 * The query logger is `queue-plan.test.ts`'s idiom, used here for a different
 * property: not which plan a statement gets, but **how many statements there
 * are**. A resolver that grows with the page is the failure this whole design is
 * shaped to avoid, and it is invisible in a passing assertion about names.
 */
let sql: postgres.Sql;
let db: Db;

/** Every statement the query builder emitted, in order. */
let logged: string[] = [];

const staffId = randomUUID();
const requesterId = randomUUID();
const requestId = randomUUID();
const principalId = randomUUID();
const grantId = randomUUID();

/**
 * A second requester, and its own request and grant, used by nothing but the
 * erasure case.
 *
 * `purgeRequester` is destructive and irreversible within the run, so a case
 * that purges the shared fixture is a case that can only ever run last — and
 * `--sequence.shuffle.tests` does not promise that. It ran first at seed 3 and
 * took the two cases above down with it, which is CLAUDE.md's own line about
 * a suite passing because of an ordering rather than because of the code.
 */
const erasedRequesterId = randomUUID();
const erasedRequestId = randomUUID();
const erasedGrantId = randomUUID();

/** A storage adapter that records nothing: `purgeRequester` deletes orphaned
 *  record PDFs after the transaction, and this fixture signs none. */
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

	// `expiresAt` is not optional here: `access_grant_inert_check` requires a
	// grant to be either live or awaiting acceptance, so a grant with neither is
	// a row the schema refuses.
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
	// Scoped to the rows this file created, and children before parents: the
	// suite shares one database, so an unscoped sweep turns this file's leftovers
	// into another file's failure. `audit_event` is not deleted from at all —
	// drizzle/0003's trigger forbids it — which is why nothing here writes one.
	await db.delete(accessGrant).where(inArray(accessGrant.id, [grantId, erasedGrantId]));
	await db.delete(accessRequest).where(inArray(accessRequest.id, [requestId, erasedRequestId]));
	await db.delete(requester).where(inArray(requester.id, [requesterId, erasedRequesterId]));
	await db.delete(servicePrincipal).where(inArray(servicePrincipal.id, [principalId]));
	await db.delete(staffUser).where(inArray(staffUser.id, [staffId]));
	await sql.end();
});

/** A row shaped like `queryEvents` returns one. Only the six columns the
 *  resolver reads matter, so the rest is filler rather than a fixture. */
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

/** Statements issued while `work` ran, and nothing from the fixture above. */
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
		// The design's cheaper half, asserted rather than assumed. A page of
		// `access_rule.*` rows carries its own names in `meta`, frozen as they read
		// on the day, so the resolver must not reach the database — and `collectIds`
		// asking `AUDIT_SUBJECT` rather than switching on `subject_type` is what
		// makes that true by construction.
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
		// The constraint §5.1 is really about. A resolver that grows with the page
		// is a hundred round trips behind a keyset pager built to avoid a single
		// count query, and no assertion about names would ever notice.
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

		// Both bounds. The upper one is the property under test; the lower one is
		// what stops it — and the empty-set case above — from passing vacuously if
		// the logger ever stopped capturing. These rows need three probes: staff,
		// access_grant, access_request.
		expect(statements.length).toBe(3);
	});

	it('reports an erased requester as erased and never returns the blanked address', async () => {
		// Purges its *own* requester, not the shared one. `purgeRequester` cannot be
		// undone inside a run, so a case that erases the shared fixture is a case
		// that must run last — and shuffling tests does not promise that.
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

		// The assertion that matters: a resolver that joined naively would publish
		// `purged-<uuid>@invalid` into a ledger that can never be corrected, which
		// is worse than the uuid it replaced.
		expect(JSON.stringify(names)).not.toContain('@invalid');
	});
});

describe('auditHistory', () => {
	it('carries the sentence and nothing personal', async () => {
		// A detail page's load is serialised to the browser whole, and an audit
		// row carries the requester's address and browser. Only these four fields
		// may cross.
		const [entry] = await auditHistory(db, [
			row({ ip: '203.0.113.7', ua: 'Mozilla/5.0 (fixture)' })
		]);

		expect(Object.keys(entry!).sort()).toEqual(['action', 'at', 'id', 'sentence']);
		expect(entry!.sentence).toContain('holder@zollern.example');
	});
});
