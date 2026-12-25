import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { rulesThatDecided } from '../../src/lib/server/access/attribution';
import { deleteRule, getRule } from '../../src/lib/server/access/rules';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRequest, accessRule, requester } from '../../src/lib/server/db/schema';
import { BY, seedRequest, seedRequester, seedRule } from '../setup/fixtures';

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
	for (const id of requests) await db.delete(accessRequest).where(eq(accessRequest.id, id));
	for (const id of requesters) await db.delete(requester).where(eq(requester.id, id));
	for (const id of rules) await db.delete(accessRule).where(eq(accessRule.id, id));
	await close();
});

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
	const { requestId, ruleId } = await decidedByRule('attribution-b.example');
	await deleteRule(db, ruleId, (await getRule(db, ruleId))!.version, BY);
	rules.splice(rules.indexOf(ruleId), 1);

	expect(await rulesThatDecided(db, [requestId])).toEqual(
		new Map([[requestId, { ruleId, pattern: null }]])
	);
});

it('reports nothing for a decision a person took', async () => {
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
	expect((await rulesThatDecided(db, [])).size).toBe(0);
});
