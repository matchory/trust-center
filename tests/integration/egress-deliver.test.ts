import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { recordEvent } from '../../src/lib/server/audit';
import {
	accessGrant,
	eventDelivery,
	eventEndpoint,
	requester
} from '../../src/lib/server/db/schema';
import { claimDeliveries, deliverClaimed } from '../../src/lib/server/egress/deliver';
import { parseAllowList } from '../../src/lib/server/egress/destination';
import { fanOut } from '../../src/lib/server/egress/fanout';
import { expectNoSensitiveAttributes, recordingSpans } from '../helpers/telemetry';
import { createEndpoint, deliverOptions, webhookFixture } from '../helpers/egress';
import { awaitHorizon } from '../helpers/horizon';

let db: Db;
let close: () => Promise<void>;

const webhooks = webhookFixture();

const spans = recordingSpans();

const OPTIONS = { ...deliverOptions(), allow: parseAllowList('127.0.0.1/32') };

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
	// An endpoint starts at the horizon; held down, it would pick up other files' events.
	await awaitHorizon(db);
});

afterEach(async () => {
	await webhooks.closeAll();
});

async function emitFallbackEvent() {
	await recordEvent(db, {
		action: 'certification.created',
		actor: { type: 'staff', id: crypto.randomUUID() },
		subjectType: 'certification',
		subjectId: crypto.randomUUID(),
		meta: { slug: 'iso-27001' }
	});
}

async function tick(...ports: number[]) {
	await awaitHorizon(db);
	const claimed = await db.transaction(async (tx) => {
		await fanOut(tx);
		return claimDeliveries(tx);
	});
	return deliverClaimed(db, claimed, deliverOptions(...ports));
}

async function deliveryRow(endpointId: string) {
	const [row] = await db
		.select()
		.from(eventDelivery)
		.where(eq(eventDelivery.endpointId, endpointId))
		.limit(1);
	return row;
}

describe('deliverClaimed', () => {
	it('POSTs the formatted body with the signature and delivery headers', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(204).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent();

		const result = await tick(server.port);

		expect(result).toEqual({ delivered: 1, failed: 0, skipped: 0 });
		expect(server.requests).toHaveLength(1);

		const request = server.requests[0]!;
		expect(request.headers['x-trust-center-event']).toBe('certification.created');
		expect(request.headers['x-trust-center-signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
		expect(JSON.parse(request.body).event).toBe('certification.created');

		const row = await deliveryRow(endpointId);
		expect(row?.status).toBe('delivered');
		expect(row?.attempts).toBe(1);
		expect(row?.lastStatusCode).toBe(204);
		expect(row?.deliveredAt).toBeInstanceOf(Date);

		// Retries re-render the body, so this id is a consumer's only way to deduplicate.
		expect(request.headers['x-trust-center-delivery']).toBe(row?.id);
		expect(JSON.parse(request.body).delivery_id).toBe(row?.id);
	});

	it('stamps last_success_at on the endpoint', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent();
		await tick(server.port);

		const [row] = await db
			.select({ lastSuccessAt: eventEndpoint.lastSuccessAt })
			.from(eventEndpoint)
			.where(eq(eventEndpoint.id, endpointId));
		expect(row?.lastSuccessAt).toBeInstanceOf(Date);
	});

	it('retries a 503 on the 1/2/4/8 schedule and fails after five attempts', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(503).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent();

		for (let attempt = 1; attempt <= 5; attempt++) {
			// The claim pushed `next_attempt_at` forward; pull it back rather than wait.
			await db.update(eventDelivery).set({ nextAttemptAt: new Date(Date.now() - 1000) });
			const result = await tick(server.port);
			expect(result.failed, `attempt ${attempt}`).toBe(1);

			const row = await deliveryRow(endpointId);
			expect(row?.attempts).toBe(attempt);
			expect(row?.status).toBe(attempt === 5 ? 'failed' : 'pending');
			expect(row?.lastError).toBe('http_status');
			expect(row?.lastStatusCode).toBe(503);
		}

		expect(server.requests).toHaveLength(5);
	});

	it('fails a 404 on the first attempt', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(404).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent();

		await tick(server.port);

		const row = await deliveryRow(endpointId);
		expect(row?.status).toBe('failed');
		expect(row?.attempts).toBe(1);
		expect(server.requests).toHaveLength(1);
	});

	it('never stores a response body', async () => {
		const server = await webhooks.serve((_request, response) =>
			response.writeHead(500).end('requester dana@acme.example could not be created')
		);
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent();
		await tick(server.port);

		const row = await deliveryRow(endpointId);
		expect(row?.lastError).toBe('http_status');
		// JSON.stringify throws on the bigint `auditSeq`.
		const serialized = JSON.stringify(row, (_key, value) =>
			typeof value === 'bigint' ? String(value) : value
		);
		expect(serialized).not.toContain('acme.example');
	});

	// A real grant of the purged requester: a random subject would be skipped as `missing` instead.
	it('skips a delivery whose subject was purged, without making a request', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
		const endpointId = await createEndpoint(db, ['access_grant.*'], { url: server.url });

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
		const [grant] = await db
			.insert(accessGrant)
			.values({
				requesterId: person!.id,
				termDays: 30,
				// `access_grant_inert_check` requires `expiresAt` or `acceptanceDueAt`.
				expiresAt: new Date(Date.now() + 30 * 86_400_000)
			})
			.returning({ id: accessGrant.id });
		await recordEvent(db, {
			action: 'access_grant.revoked',
			actor: { type: 'staff', id: crypto.randomUUID() },
			subjectType: 'access_grant',
			subjectId: grant!.id
		});
		await db.update(requester).set({ purgedAt: new Date() }).where(eq(requester.id, person!.id));

		const result = await tick(server.port);

		expect(result.skipped).toBe(1);
		expect(server.requests).toHaveLength(0);
		const row = await deliveryRow(endpointId);
		expect(row?.status).toBe('skipped');
		expect(row?.attempts).toBe(0);
	});

	it('delivers to a healthy endpoint in the same tick as a black-holing one', async () => {
		const blackhole = await webhooks.serve(() => {
			/* never responds */
		});
		const healthy = await webhooks.serve((_request, response) => response.writeHead(200).end());

		await createEndpoint(db, ['certification.*'], { url: blackhole.url });
		const healthyId = await createEndpoint(db, ['certification.*'], { url: healthy.url });
		await emitFallbackEvent();

		await awaitHorizon(db);
		const claimed = await db.transaction(async (tx) => {
			await fanOut(tx);
			return claimDeliveries(tx);
		});

		expect(new Set(claimed.map((row) => row.endpointId)).size).toBe(2);

		await deliverClaimed(db, claimed, deliverOptions(blackhole.port, healthy.port));
		expect(healthy.requests).toHaveLength(1);

		const row = await deliveryRow(healthyId);
		expect(row?.status).toBe('delivered');
	}, 30_000);

	it('fails only the row whose stored URL no longer validates', async () => {
		const healthy = await webhooks.serve((_request, response) => response.writeHead(200).end());

		// Neither 80 nor 443, and no allow entry names it.
		const badId = await createEndpoint(db, ['certification.*'], {
			url: 'https://hooks.example.test:8443/a'
		});
		const healthyId = await createEndpoint(db, ['certification.*'], { url: healthy.url });
		await emitFallbackEvent();

		await awaitHorizon(db);
		const claimed = await db.transaction(async (tx) => {
			await fanOut(tx);
			return claimDeliveries(tx);
		});
		expect(new Set(claimed.map((row) => row.endpointId)).size).toBe(2);

		const result = await deliverClaimed(db, claimed, deliverOptions(healthy.port));

		expect(result).toMatchObject({ delivered: 1, failed: 1 });
		expect(healthy.requests).toHaveLength(1);
		expect((await deliveryRow(healthyId))?.status).toBe('delivered');
		const bad = await deliveryRow(badId);
		expect(bad?.lastError).toBe('url');
		expect(bad?.status).toBe('failed');
		expect(bad?.attempts).toBe(1);
	});

	it('claims at most five rows per endpoint and twenty-five overall', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		for (let index = 0; index < 8; index++) await emitFallbackEvent();

		await awaitHorizon(db);
		const claimed = await db.transaction(async (tx) => {
			await fanOut(tx);
			return claimDeliveries(tx);
		});

		expect(claimed).toHaveLength(5);
		expect(claimed.every((row) => row.endpointId === endpointId)).toBe(true);
	});

	it('does not claim a row a concurrent tick already claimed', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
		await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent();

		await awaitHorizon(db);
		const first = await db.transaction(async (tx) => {
			await fanOut(tx);
			return claimDeliveries(tx);
		});
		const second = await db.transaction((tx) => claimDeliveries(tx));

		expect(first).toHaveLength(1);
		expect(second).toHaveLength(0);
	});

	// Covers the claim's first query only: the second's `enabled` check guards a race not reproduced here.
	it('does not claim a pending delivery on an already-disabled endpoint', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent();

		await awaitHorizon(db);
		await db.transaction((tx) => fanOut(tx));
		await db
			.update(eventEndpoint)
			.set({ enabled: false, disabledAt: new Date(), disabledReason: 'test' })
			.where(eq(eventEndpoint.id, endpointId));

		const claimed = await db.transaction((tx) => claimDeliveries(tx));

		expect(claimed).toHaveLength(0);
	});

	it('records signing_key_missing without making a request when a generic endpoint has no key', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent();

		await awaitHorizon(db);
		const claimed = await db.transaction(async (tx) => {
			await fanOut(tx);
			return claimDeliveries(tx);
		});
		const result = await deliverClaimed(db, claimed, { ...OPTIONS, signingKey: undefined });

		expect(result.failed).toBe(1);
		expect(server.requests).toHaveLength(0);
		const row = await deliveryRow(endpointId);
		expect(row?.lastError).toBe('signing_key_missing');
	});

	it('refuses a destination that resolves into denied space at delivery time', async () => {
		const endpointId = await createEndpoint(db, ['certification.*'], {
			url: 'https://metadata.example.test/a'
		});
		await emitFallbackEvent();

		await awaitHorizon(db);
		const claimed = await db.transaction(async (tx) => {
			await fanOut(tx);
			return claimDeliveries(tx);
		});
		const result = await deliverClaimed(db, claimed, {
			...OPTIONS,
			lookup: async () => [{ address: '169.254.169.254', family: 4 }]
		});

		expect(result.failed).toBe(1);
		const row = await deliveryRow(endpointId);
		expect(row?.status).toBe('failed');
		expect(row?.lastError).toBe('destination_denied');
		expect(row?.attempts).toBe(1);
	});
});

describe('delivery telemetry', () => {
	it('carries no address, token, IP or endpoint name on the event deliver span', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(204).end());
		const name = 'alerts@acme.example via 10.1.2.3';
		const endpointId = await createEndpoint(db, ['certification.*'], {
			url: `${server.url}?token=SECRET`,
			name
		});
		await emitFallbackEvent();

		expect(await tick(server.port)).toEqual({ delivered: 1, failed: 0, skipped: 0 });

		const span = spans().find((finished) => finished.name === 'event deliver');
		expectNoSensitiveAttributes(span, name, 'SECRET', '127.0.0.1');
		expect(span?.attributes['egress.endpoint_id']).toBe(endpointId);
		expect(span?.attributes['egress.action']).toBe('certification.created');
		expect(span?.attributes['egress.format']).toBe('generic');
		expect(span?.attributes['http.response.status_code']).toBe(204);
	});
});
