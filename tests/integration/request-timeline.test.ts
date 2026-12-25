import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { deleteRule, getRule } from '../../src/lib/server/access/rules';
import { requestTimeline } from '../../src/lib/server/access/timeline';
import { recordEvent } from '../../src/lib/server/audit';
import { createDb, type Db } from '../../src/lib/server/db';
import { accessRequest, accessRule, requester, staffUser } from '../../src/lib/server/db/schema';
import { BY, seedRequest, seedRequester, seedRule, seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

const requests: string[] = [];
const requesters: string[] = [];
const rules: string[] = [];
const staff: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	for (const id of requests) await db.delete(accessRequest).where(eq(accessRequest.id, id));
	for (const id of requesters) await db.delete(requester).where(eq(requester.id, id));
	for (const id of rules) await db.delete(accessRule).where(eq(accessRule.id, id));
	for (const id of staff) await db.delete(staffUser).where(eq(staffUser.id, id));
	await close();
});

async function request(domain: string) {
	const requesterId = await seedRequester(db, { email: `timeline-${randomUUID()}@${domain}` });
	requesters.push(requesterId);
	const requestId = await seedRequest(db, { requesterId, status: 'pending' });
	requests.push(requestId);

	const event = (action: string, meta: Record<string, unknown> = {}) =>
		recordEvent(db, {
			action,
			actor: { type: 'requester', id: requesterId },
			subjectType: 'access_request',
			subjectId: requestId,
			meta
		});

	return { requestId, event };
}

it('tells a request no rule matched, then a question and a person’s approval, in order', async () => {
	const { requestId, event } = await request('timeline-a.example');
	const staffId = await seedStaff(db);
	staff.push(staffId);
	const name = 'An Approver';

	await event('access_request.submitted', { documentCount: 1 });
	await event('access_request.pending', { ruleId: null, grantId: null });
	for (const [action, meta] of [
		['access_request.info_requested', { termDays: 30, grantId: null }],
		['access_request.approved', { termDays: 14, grantId: 'grant-id' }]
	] as const) {
		await recordEvent(db, {
			action,
			actor: { type: 'staff', id: staffId },
			subjectType: 'access_request',
			subjectId: requestId,
			meta
		});
	}

	const timeline = await requestTimeline(db, requestId);

	expect(timeline.map((entry) => entry.step)).toEqual([
		'submitted',
		'verified',
		'held',
		'asked',
		'approved'
	]);
	expect(new Set(timeline.map((entry) => entry.key)).size).toBe(5);
	expect(timeline[2]).toMatchObject({ rule: null, blockedBy: null, staff: null });
	expect(timeline[3]).toMatchObject({ staff: name, termDays: null, grantId: null });
	expect(timeline[4]).toMatchObject({ staff: name, termDays: 14, grantId: 'grant-id' });
});

it('names the rule that decided, and says why one that matched still left it to a person', async () => {
	const ruleId = await seedRule(db, { pattern: 'timeline-b.example', tiers: ['request'] });
	rules.push(ruleId);

	const approved = await request('timeline-b.example');
	await approved.event('access_request.approved', { ruleId, grantId: 'grant-id' });

	const held = await request('timeline-b.example');
	await held.event('access_request.pending', { ruleId, grantId: null, blockedBy: 'tier' });

	expect((await requestTimeline(db, approved.requestId)).at(-1)).toMatchObject({
		step: 'approved',
		staff: null,
		rule: { pattern: 'timeline-b.example' },
		grantId: 'grant-id'
	});
	expect((await requestTimeline(db, held.requestId)).at(-1)).toMatchObject({
		step: 'held',
		rule: { pattern: 'timeline-b.example' },
		blockedBy: 'tier'
	});

	await deleteRule(db, ruleId, (await getRule(db, ruleId))!.version, BY);
	rules.splice(rules.indexOf(ruleId), 1);

	expect((await requestTimeline(db, approved.requestId)).at(-1)?.rule).toEqual({ pattern: null });
});
