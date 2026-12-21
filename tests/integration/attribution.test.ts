import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { requestArrival, rulesThatDecided } from '../../src/lib/server/access/attribution';
import { deleteRule } from '../../src/lib/server/access/rules';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRequest, accessRule, requester } from '../../src/lib/server/db/schema';
import { seedRequest, seedRequester, seedRule } from '../setup/fixtures';

/** Who the configuration this file writes is recorded against: a staff id the log only stores. */
const BY = { staffId: '00000000-0000-4000-8000-00000000b0b0' };

let db: Db;
let close: () => Promise<void>;

const requests: string[] = [];
const requesters: string[] = [];
const rules: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	// Scoped to rows this file created. `audit_event` is append-only by trigger
	// (drizzle/0003) and is deliberately not cleaned: the events written here are
	// the fixture, and nothing in the suite counts rows in that table.
	for (const id of requests) await db.delete(accessRequest).where(eq(accessRequest.id, id));
	for (const id of requesters) await db.delete(requester).where(eq(requester.id, id));
	for (const id of rules) await db.delete(accessRule).where(eq(accessRule.id, id));
	await close();
});

/** A request decided by a rule, as `verify.ts` records one. */
async function decidedByRule(pattern: string): Promise<{ requestId: string; ruleId: string }> {
	const requesterId = await seedRequester(db, { email: `rule-${Date.now()}@${pattern}` });
	requesters.push(requesterId);

	const requestId = await seedRequest(db, { requesterId, status: 'approved' });
	requests.push(requestId);

	const ruleId = await seedRule(db, { pattern, tiers: ['request'] });
	rules.push(ruleId);

	await recordEvent(db, {
		action: 'access_request.approved',
		actor: { type: 'requester', id: requesterId },
		subjectType: 'access_request',
		subjectId: requestId,
		meta: { ruleId, domain: pattern, grantId: null }
	});

	return { requestId, ruleId };
}

it('names the rule a decision recorded', async () => {
	const { requestId, ruleId } = await decidedByRule('attribution-a.example');

	const found = await rulesThatDecided(db, [requestId]);

	expect(found.get(requestId)).toEqual({ ruleId, pattern: 'attribution-a.example' });
});

it('says a rule is gone rather than inventing a name for it', async () => {
	// A2's row must not go blank, and it must not guess: the id in the ledger is
	// permanent, the rule row is not.
	const { requestId, ruleId } = await decidedByRule('attribution-b.example');
	await deleteRule(db, ruleId, BY);
	rules.splice(rules.indexOf(ruleId), 1);

	expect(await rulesThatDecided(db, [requestId])).toEqual(
		new Map([[requestId, { ruleId, pattern: null }]])
	);
});

it('reports nothing for a decision a person took', async () => {
	// The staff route writes the same action name with no `ruleId`, and that
	// absence is the whole discriminator — a request with an entry here is one A2
	// badges auto-approved.
	const requesterId = await seedRequester(db, { email: `staff-${Date.now()}@attribution.example` });
	requesters.push(requesterId);
	const requestId = await seedRequest(db, { requesterId, status: 'approved' });
	requests.push(requestId);

	await recordEvent(db, {
		action: 'access_request.approved',
		actor: { type: 'requester', id: requesterId },
		subjectType: 'access_request',
		subjectId: requestId,
		meta: { domain: 'attribution.example', tiers: ['request'], documentCount: 0 }
	});

	expect((await rulesThatDecided(db, [requestId])).size).toBe(0);
	// And an empty ask costs no query at all — the queue calls this with the
	// auto-decided subset, which is usually empty.
	expect((await rulesThatDecided(db, [])).size).toBe(0);
});

/**
 * A3's provenance header reads the event *verification* wrote, which is the
 * first `access_request.<status>` under the subject. These three cases pin the
 * left join that resolves its rule: a matched rule, a deleted one, and none at
 * all — the last being what A3 renders as "no matching access rule, so it came
 * to review".
 */
it('reads when the address was verified, and which rule sent it to review', async () => {
	const { requestId, ruleId } = await decidedByRule('attribution-c.example');

	const arrival = await requestArrival(db, requestId);

	expect(arrival?.rule).toEqual({ ruleId, pattern: 'attribution-c.example' });
	expect(arrival?.verifiedAt).toBeInstanceOf(Date);
});

it('reports a deleted rule as gone rather than as no rule', async () => {
	const { requestId, ruleId } = await decidedByRule('attribution-d.example');
	await deleteRule(db, ruleId, BY);
	rules.splice(rules.indexOf(ruleId), 1);

	expect((await requestArrival(db, requestId))?.rule).toEqual({ ruleId, pattern: null });
});

it('reports no rule for a request that matched none', async () => {
	const requesterId = await seedRequester(db, { email: `none-${Date.now()}@attribution.example` });
	requesters.push(requesterId);
	const requestId = await seedRequest(db, { requesterId, status: 'pending' });
	requests.push(requestId);

	await recordEvent(db, {
		action: 'access_request.pending',
		actor: { type: 'requester', id: requesterId },
		subjectType: 'access_request',
		subjectId: requestId,
		meta: { ruleId: null, domain: 'attribution.example', grantId: null }
	});

	const arrival = await requestArrival(db, requestId);

	expect(arrival?.rule).toBeNull();
	expect(arrival?.verifiedAt).toBeInstanceOf(Date);
	// A request whose verification predates this event carrying `ruleId` at all,
	// or one never verified, has no arrival to report rather than a wrong one.
	expect(await requestArrival(db, crypto.randomUUID())).toBeNull();
});
