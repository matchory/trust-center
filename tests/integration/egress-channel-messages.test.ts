import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { recordEvent } from '../../src/lib/server/audit';
import {
	accessRequest,
	accessRequestTier,
	channelMessage,
	eventEndpoint,
	requester,
	staffUser
} from '../../src/lib/server/db/schema';
import { MAX_ATTEMPTS } from '../../src/lib/server/egress/client';
import { claimMessages, redrawMessages } from '../../src/lib/server/egress/messages';
import { purgeRequester } from '../../src/lib/server/purge';
import { createLocalStorage } from '../../src/lib/server/storage/local';
import { createEndpoint, deliverOptions, tick, webhookFixture } from '../helpers/egress';
import { awaitHorizon } from '../helpers/horizon';
import { seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;
let staffId: string;

const servers = webhookFixture();
const TS = '1767000000.000100';

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	staffId = await seedStaff(db);
});

beforeEach(async () => {
	await db.delete(channelMessage);
	await db.delete(eventEndpoint);
	await awaitHorizon(db);
});

afterEach(servers.closeAll);

afterAll(async () => {
	await db.delete(channelMessage);
	await db.delete(eventEndpoint);
	await db.delete(accessRequest);
	await db.delete(requester);
	await db.delete(staffUser).where(eq(staffUser.id, staffId));
	await close();
});

async function slack() {
	let answer: Record<string, unknown> = { ok: true, ts: TS };
	const server = await servers.serve((_request, response) =>
		response.writeHead(200).end(JSON.stringify(answer))
	);
	const options = {
		...deliverOptions(server.port),
		channels: { slack: { botToken: 'xoxb-test' } },
		origins: { slack: server.url }
	};
	return {
		options,
		answers: (next: Record<string, unknown>) => (answer = next),
		bodies: () => server.requests.map((request) => JSON.parse(request.body))
	};
}

async function postedRequest(options: Awaited<ReturnType<typeof slack>>['options']) {
	const endpointId = await createEndpoint(db, ['topic:requests_waiting'], {
		kind: 'slack',
		url: null,
		channelId: 'C0123456789'
	});
	const [person] = await db
		.insert(requester)
		.values({
			email: `p-${crypto.randomUUID()}@acme.example`,
			name: 'Dana Vogel',
			company: 'Acme GmbH',
			companyDomain: 'acme.example',
			locale: 'en'
		})
		.returning({ id: requester.id });
	const [request] = await db
		.insert(accessRequest)
		.values({ requesterId: person!.id, status: 'pending' })
		.returning({ id: accessRequest.id });
	await db.insert(accessRequestTier).values({ requestId: request!.id, tier: 'nda' });
	await recordEvent(db, {
		action: 'access_request.pending',
		actor: { type: 'requester', id: person!.id },
		subjectType: 'access_request',
		subjectId: request!.id
	});
	expect(await tick(db, options)).toMatchObject({ delivered: 1 });
	return { endpointId, requesterId: person!.id, requestId: request!.id };
}

const decide = (requestId: string) =>
	db
		.update(accessRequest)
		.set({ status: 'approved', decidedByStaffId: staffId, decidedAt: new Date() })
		.where(eq(accessRequest.id, requestId));

const erase = (requesterId: string) =>
	purgeRequester(db, {
		requesterId,
		staffUserId: staffId,
		ip: null,
		storage: createLocalStorage('./data/storage')
	});

async function redraw(options: Awaited<ReturnType<typeof slack>>['options']): Promise<number> {
	const claimed = await db.transaction((tx) => claimMessages(tx, options.channels));
	await redrawMessages(db, claimed, options);
	return claimed.length;
}

const stored = () => db.select().from(channelMessage);

describe('a message about a request', () => {
	it('lists what was requested, and is remembered with its place', async () => {
		const { options, bodies } = await slack();
		const { requesterId, requestId } = await postedRequest(options);

		expect(JSON.stringify(bodies()[0])).toContain('Requested: Everything under an agreement');
		expect(await stored()).toMatchObject([
			{ kind: 'slack', messageId: TS, requesterId, openRequestId: requestId }
		]);
	});

	it('is left alone while the request waits', async () => {
		const { options } = await slack();
		const { requestId } = await postedRequest(options);
		expect(await redraw(options)).toBe(0);
		await db
			.update(accessRequest)
			.set({ status: 'info_requested' })
			.where(eq(accessRequest.id, requestId));
		expect(await redraw(options)).toBe(0);
	});

	it('says once who decided, even after its channel is gone from the console', async () => {
		const { options, bodies } = await slack();
		const { requestId, endpointId } = await postedRequest(options);
		await decide(requestId);
		await db.delete(eventEndpoint).where(eq(eventEndpoint.id, endpointId));

		expect(await redraw(options)).toBe(1);
		const [staff] = await db.select().from(staffUser).where(eq(staffUser.id, staffId));
		expect(bodies()[1]).toMatchObject({ channel: 'C0123456789', ts: TS });
		expect(JSON.stringify(bodies()[1])).toContain(`Approved by ${staff!.name}`);
		expect(await redraw(options)).toBe(0);
		expect(await stored()).toMatchObject([{ openRequestId: null, endpointId: null }]);
	});

	it('is claimed by one worker at a time', async () => {
		const { options } = await slack();
		await decide((await postedRequest(options)).requestId);
		const claim = () => db.transaction((tx) => claimMessages(tx, options.channels));
		expect((await claim()).length).toBe(1);
		expect(await claim()).toEqual([]);
	});

	it('is not tried while its service has no credentials', async () => {
		const { options } = await slack();
		await decide((await postedRequest(options)).requestId);
		expect(await redraw({ ...options, channels: {} as typeof options.channels })).toBe(0);
	});
});

describe('erasing the person', () => {
	it('blanks the message and forgets it', async () => {
		const { options, bodies } = await slack();
		await erase((await postedRequest(options)).requesterId);

		expect(await redraw(options)).toBe(1);
		const text = JSON.stringify(bodies()[1]);
		expect(bodies()[1].ts).toBe(TS);
		expect(text).toContain('has since been erased');
		expect(text).not.toMatch(/Dana|Acme|acme/);
		expect(await stored()).toEqual([]);
	});

	it('blanks a message that was already redrawn for the decision', async () => {
		const { options, bodies } = await slack();
		const { requestId, requesterId } = await postedRequest(options);
		await decide(requestId);
		await redraw(options);
		await erase(requesterId);
		await redraw(options);
		expect(JSON.stringify(bodies()[2])).not.toMatch(/Dana|Acme/);
		expect(await stored()).toEqual([]);
	});

	it('writes no name when the erasure falls between the claim and the change', async () => {
		const { options, bodies } = await slack();
		const { requestId, requesterId } = await postedRequest(options);
		await decide(requestId);
		const claimed = await db.transaction((tx) => claimMessages(tx, options.channels));
		await erase(requesterId);
		await redrawMessages(db, claimed, options);
		expect(bodies()).toHaveLength(1);

		expect(await redraw(options)).toBe(1);
		expect(JSON.stringify(bodies()[1])).not.toMatch(/Dana|Acme/);
	});

	it('goes on trying after the last attempt a decision would get', async () => {
		const { options, answers } = await slack();
		await erase((await postedRequest(options)).requesterId);
		await db.update(channelMessage).set({ attempts: MAX_ATTEMPTS });
		answers({ ok: false, error: 'cant_update_message' });
		await redraw(options);
		expect(await stored()).toMatchObject([{ attempts: MAX_ATTEMPTS + 1 }]);

		await db.update(channelMessage).set({ nextAttemptAt: sql`now()` });
		answers({ ok: false, error: 'message_not_found' });
		await redraw(options);
		expect(await stored()).toEqual([]);
	});
});
