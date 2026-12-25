import { count, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, eventDelivery, eventEndpoint, setting } from '../../src/lib/server/db/schema';
import { checkSigningKeyCanary } from '../../src/lib/server/egress/canary';
import { updateEndpoint } from '../../src/lib/server/egress/endpoints';
import { CANARY_SETTING_KEY } from '../../src/lib/server/egress/secret';
import {
	createEndpoint,
	deliverOptions,
	emitFallbackEvent,
	tick,
	webhookFixture
} from '../helpers/egress';
import { awaitHorizon } from '../helpers/horizon';

let db: Db;
let close: () => Promise<void>;

const webhooks = webhookFixture();

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

beforeEach(async () => {
	await db.delete(eventEndpoint);
	await db.delete(setting).where(eq(setting.key, CANARY_SETTING_KEY));
	// An endpoint starts at the horizon; held down, it would pick up other files' events.
	await awaitHorizon(db);
});

afterEach(async () => {
	await webhooks.closeAll();
});

async function subjectCount(endpointId: string): Promise<number> {
	const [row] = await db
		.select({ n: count() })
		.from(auditEvent)
		.where(eq(auditEvent.subjectId, endpointId));
	return Number(row?.n ?? 0);
}

async function emitAndDeliver(port: number, events = 1) {
	for (let i = 0; i < events; i++) await emitFallbackEvent(db);
	return tick(db, deliverOptions(port));
}

async function endpointRow(id: string) {
	const [row] = await db.select().from(eventEndpoint).where(eq(eventEndpoint.id, id));
	return row!;
}

const ACTOR = { staffUserId: crypto.randomUUID(), ip: null };
const SIGNED = { signingKey: 'k'.repeat(32) };
const NEW_ADDRESS = {
	name: 'n8n',
	url: 'https://new.example.test/hook',
	patterns: ['certification.*']
};

describe('switching a failing endpoint off', () => {
	const failing = () => webhooks.serve((_request, response) => response.writeHead(500).end());

	it('happens at a failure five days after the first, once, and keeps the URL out of the log', async () => {
		const server = await failing();
		const id = await createEndpoint(db, ['certification.*'], {
			url: `${server.url}?secret=abc123`,
			failingSince: sql`now() - interval '121 hours'`,
			lastFailureAt: sql`now() - interval '24 hours'`
		});
		await emitAndDeliver(server.port, 3);

		// The first failure switched it off, so the rest of the batch is not sent.
		expect(server.requests).toHaveLength(1);
		expect(await endpointRow(id)).toMatchObject({
			enabled: false,
			disabledReason: 'no delivery succeeded in 120 hours'
		});

		const events = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, id));
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			action: 'event_endpoint.disabled',
			subjectType: 'event_endpoint',
			actorType: 'system',
			meta: { name: 'n8n', kind: 'webhook', lastStatusCode: 500 }
		});
		expect(JSON.stringify(events[0]!.meta)).not.toContain('abc123');
	});

	it('does not follow from one failure after a long quiet spell', async () => {
		const server = await failing();
		const id = await createEndpoint(db, ['certification.*'], {
			url: server.url,
			createdAt: sql`now() - interval '60 days'`
		});
		await emitAndDeliver(server.port);

		const row = await endpointRow(id);
		expect(row.enabled).toBe(true);
		expect(row.failingSince).toBeInstanceOf(Date);
	});

	it('does not follow from two failures with a quiet spell between them', async () => {
		const server = await failing();
		const id = await createEndpoint(db, ['certification.*'], {
			url: server.url,
			failingSince: sql`now() - interval '144 hours'`,
			lastFailureAt: sql`now() - interval '72 hours'`
		});
		await emitAndDeliver(server.port);

		const row = await endpointRow(id);
		expect(row.enabled).toBe(true);
		expect(Date.now() - row.failingSince!.getTime()).toBeLessThan(60_000);
	});

	it('does not follow from a message the service refuses', async () => {
		const slack = await webhooks.serve((_request, response) =>
			response.writeHead(200).end('{"ok":false,"error":"invalid_blocks"}')
		);
		const id = await createEndpoint(db, ['certification.*'], {
			kind: 'slack',
			url: null,
			channelId: 'C0123456789'
		});
		await emitFallbackEvent(db);
		const result = await tick(db, {
			...deliverOptions(slack.port),
			channels: { slack: { botToken: 'xoxb-test' } },
			origins: { slack: slack.url }
		});

		expect(result.failed).toBe(1);
		expect((await endpointRow(id)).failingSince).toBeNull();
	});

	it('does not happen to a new address because the old one is gone', async () => {
		let id = '';
		const server = await webhooks.serve((_request, response) => {
			void updateEndpoint(db, id, NEW_ADDRESS, ACTOR, SIGNED).then(() =>
				response.writeHead(410).end()
			);
		});
		id = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitAndDeliver(server.port, 2);

		expect(server.requests).toHaveLength(1);
		expect(await endpointRow(id)).toMatchObject({ enabled: true, failingSince: null });
		const deliveries = await db
			.select()
			.from(eventDelivery)
			.where(eq(eventDelivery.endpointId, id));
		expect(deliveries.map((row) => [row.status, row.attempts])).toEqual([
			['pending', 0],
			['pending', 0]
		]);
	});

	it('leaves a delivery alone that was skipped while it was sent', async () => {
		let id = '';
		const server = await webhooks.serve((_request, response) => {
			void db
				.update(eventDelivery)
				.set({ status: 'skipped' })
				.where(eq(eventDelivery.endpointId, id))
				.then(() => response.writeHead(500).end());
		});
		id = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitAndDeliver(server.port);

		expect(server.requests).toHaveLength(1);
		const [row] = await db
			.select({ status: eventDelivery.status })
			.from(eventDelivery)
			.where(eq(eventDelivery.endpointId, id));
		expect(row?.status).toBe('skipped');
	});

	it('starts over at a success', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
		const id = await createEndpoint(db, ['certification.*'], {
			url: server.url,
			failingSince: sql`now() - interval '119 hours'`
		});
		await emitAndDeliver(server.port);

		expect((await endpointRow(id)).failingSince).toBeNull();
	});

	it('happens at once when the receiver answers 410', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(410).end());
		const id = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitAndDeliver(server.port, 2);

		expect(server.requests).toHaveLength(1);
		expect(await endpointRow(id)).toMatchObject({
			enabled: false,
			disabledReason: 'the receiver answered 410 Gone'
		});
	});
});

describe('the loop-prevention rule', () => {
	// An event written on delivery would match its own endpoint's filter and loop without end.
	it('writes no audit event for a delivery, whether it succeeds or fails', async () => {
		let calls = 0;
		const server = await webhooks.serve((_request, response) => {
			calls++;
			response.writeHead(calls === 1 ? 200 : 500).end();
		});
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });

		expect(await emitAndDeliver(server.port, 5)).toEqual({ delivered: 1, failed: 4, skipped: 0 });
		expect(await subjectCount(endpointId)).toBe(0);
	});
});

describe('checkSigningKeyCanary', () => {
	it('stores the canary on first use and matches thereafter', async () => {
		expect(await checkSigningKeyCanary(db, 'k'.repeat(32))).toBe('ok');
		expect(await checkSigningKeyCanary(db, 'k'.repeat(32))).toBe('ok');
	});

	it('reports a mismatch when the root key changed', async () => {
		await checkSigningKeyCanary(db, 'k'.repeat(32));
		expect(await checkSigningKeyCanary(db, 'j'.repeat(32))).toBe('mismatch');
	});

	it('reports absent when no key is configured', async () => {
		expect(await checkSigningKeyCanary(db, undefined)).toBe('absent');
	});

	it('does not store a canary for an absent key', async () => {
		await checkSigningKeyCanary(db, undefined);
		const rows = await db.select().from(setting).where(eq(setting.key, CANARY_SETTING_KEY));
		expect(rows).toHaveLength(0);
	});
});
