import { createHmac } from 'node:crypto';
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
import {
	revealEndpointSecret,
	setEndpointEnabled,
	updateEndpoint
} from '../../src/lib/server/egress/endpoints';
import { MAX_ATTEMPTS } from '../../src/lib/server/egress/client';
import { fanOut } from '../../src/lib/server/egress/fanout';
import { expectNoSensitiveAttributes, recordingSpans } from '../helpers/telemetry';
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
		await emitFallbackEvent(db);

		const result = await tick(db, deliverOptions(server.port));

		expect(result).toEqual({ delivered: 1, failed: 0, skipped: 0 });
		expect(server.requests).toHaveLength(1);

		const request = server.requests[0]!;
		expect(JSON.parse(request.body).type).toBe('certification.created');
		const secret = await revealEndpointSecret(db, endpointId, { signingKey: 'k'.repeat(32) });
		if (!('secret' in secret)) throw new Error('no secret');
		const { headers } = request;
		const expected = createHmac('sha256', Buffer.from(secret.secret.slice(6), 'base64'))
			.update(`${headers['webhook-id']}.${headers['webhook-timestamp']}.${request.body}`)
			.digest('base64');
		expect(headers['webhook-signature']).toBe(`v1,${expected}`);

		const row = await deliveryRow(endpointId);
		expect(row?.status).toBe('delivered');
		expect(row?.attempts).toBe(1);
		expect(row?.lastStatusCode).toBe(204);
		expect(row?.deliveredAt).toBeInstanceOf(Date);

		// Retries re-render the body, so this id is a consumer's only way to deduplicate.
		expect(headers['webhook-id']).toBe(row?.id);
	});

	it('retries a 503 and gives up after the last attempt', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(503).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent(db);

		for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
			// The claim pushed `next_attempt_at` forward; pull it back rather than wait.
			await db.update(eventDelivery).set({ nextAttemptAt: new Date(Date.now() - 1000) });
			const result = await tick(db, deliverOptions(server.port));
			expect(result.failed, `attempt ${attempt}`).toBe(1);

			const row = await deliveryRow(endpointId);
			expect(row?.attempts).toBe(attempt);
			expect(row?.status).toBe(attempt === MAX_ATTEMPTS ? 'failed' : 'pending');
			expect(row?.lastError).toBe('http_status');
			expect(row?.lastStatusCode).toBe(503);
		}

		expect(server.requests).toHaveLength(MAX_ATTEMPTS);
	});

	it('retries a 404 too: a receiver being set up answers it', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(404).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent(db);

		await tick(db, deliverOptions(server.port));

		const row = await deliveryRow(endpointId);
		expect(row?.status).toBe('pending');
		expect(row?.attempts).toBe(1);
		expect(server.requests).toHaveLength(1);
	});

	it('retries when the name does not resolve for a moment', async () => {
		const endpointId = await createEndpoint(db, ['certification.*']);
		await emitFallbackEvent(db);

		await tick(db, {
			...deliverOptions(),
			lookup: () => Promise.reject(Object.assign(new Error('again'), { code: 'EAI_AGAIN' }))
		});

		expect(await deliveryRow(endpointId)).toMatchObject({
			status: 'pending',
			attempts: 1,
			lastError: 'network'
		});
	});

	it('goes on with the batch when one delivery throws', async () => {
		const server = await webhooks.serve((_request, response) =>
			response.writeHead(200).end('{"ok":true}')
		);
		const broken = await createEndpoint(db, ['certification.*'], {
			kind: 'slack',
			url: null,
			channelId: 'C0123456789'
		});
		const healthy = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent(db);

		const result = await tick(db, {
			...deliverOptions(server.port),
			channels: { slack: { botToken: 'xoxb-line\nbreak' } },
			origins: { slack: server.url }
		});

		expect(result).toEqual({ delivered: 1, failed: 1, skipped: 0 });
		expect((await deliveryRow(broken))?.attempts).toBe(1);
		expect((await deliveryRow(healthy))?.status).toBe('delivered');
	});

	it('never stores a response body', async () => {
		const server = await webhooks.serve((_request, response) =>
			response.writeHead(500).end('requester dana@acme.example could not be created')
		);
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent(db);
		await tick(db, deliverOptions(server.port));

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

		const result = await tick(db, deliverOptions(server.port));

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
		await emitFallbackEvent(db);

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
		await emitFallbackEvent(db);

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
		for (let index = 0; index < 8; index++) await emitFallbackEvent(db);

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
		await emitFallbackEvent(db);

		await awaitHorizon(db);
		const first = await db.transaction(async (tx) => {
			await fanOut(tx);
			return claimDeliveries(tx);
		});
		const second = await db.transaction((tx) => claimDeliveries(tx));

		expect(first).toHaveLength(1);
		expect(second).toHaveLength(0);
	});

	describe('a batch that is still being sent', () => {
		const ACTOR = { staffUserId: crypto.randomUUID(), ip: null };

		async function claimOne(url: string) {
			const id = await createEndpoint(db, ['certification.*'], { url });
			await emitFallbackEvent(db);
			await awaitHorizon(db);
			const claimed = await db.transaction(async (tx) => {
				await fanOut(tx);
				return claimDeliveries(tx);
			});
			expect(claimed).toHaveLength(1);
			return { id, claimed };
		}

		it('sends nothing more to an address that was corrected, and all of it to the new one', async () => {
			const before = await webhooks.serve((_request, response) => response.writeHead(200).end());
			const after = await webhooks.serve((_request, response) => response.writeHead(200).end());
			const options = deliverOptions(before.port, after.port);
			const { id, claimed } = await claimOne(before.url);

			await updateEndpoint(
				db,
				id,
				{ name: 'n8n', url: after.url, patterns: ['certification.*'] },
				ACTOR,
				options
			);
			const result = await deliverClaimed(db, claimed, options);
			expect(result).toEqual({ delivered: 0, failed: 0, skipped: 0 });
			expect(before.requests).toHaveLength(0);

			await tick(db, options);
			expect(before.requests).toHaveLength(0);
			expect(after.requests).toHaveLength(1);
			expect((await deliveryRow(id))?.status).toBe('delivered');
		});

		it('sends nothing to an address the claim read just before it was corrected', async () => {
			const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
			const { id, claimed } = await claimOne(server.url);

			await db
				.update(eventEndpoint)
				.set({ url: 'https://new.example.test/hook' })
				.where(eq(eventEndpoint.id, id));
			await deliverClaimed(db, claimed, deliverOptions(server.port));

			expect(server.requests).toHaveLength(0);
			expect((await deliveryRow(id))?.status).toBe('pending');
		});

		it('sends nothing more to an endpoint that was disabled', async () => {
			const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
			const { id, claimed } = await claimOne(server.url);

			await setEndpointEnabled(db, 'webhook', id, { enabled: false }, ACTOR);
			await deliverClaimed(db, claimed, deliverOptions(server.port));

			expect(server.requests).toHaveLength(0);
			expect((await deliveryRow(id))?.status).toBe('pending');
		});

		it('does not send what a later tick has claimed, nor count its own failure against it', async () => {
			let id = '';
			const server = await webhooks.serve((_request, response) => {
				void (async () => {
					await setEndpointEnabled(db, 'webhook', id, { enabled: false }, ACTOR);
					await setEndpointEnabled(db, 'webhook', id, { enabled: true }, ACTOR);
					expect(await db.transaction((tx) => claimDeliveries(tx))).toHaveLength(1);
				})().finally(() => response.writeHead(500).end());
			});
			const first = await claimOne(server.url);
			id = first.id;
			await db.update(eventDelivery).set({ attempts: 9 }).where(eq(eventDelivery.endpointId, id));
			const stale = [{ ...first.claimed[0]!, attempts: 9 }];

			await deliverClaimed(db, stale, deliverOptions(server.port));
			expect(await deliveryRow(id)).toMatchObject({ status: 'pending', attempts: 0 });

			await deliverClaimed(db, stale, deliverOptions(server.port));
			expect(server.requests).toHaveLength(1);
		});
	});

	// Covers the claim's first query only: the second's `enabled` check guards a race not reproduced here.
	it('does not claim a pending delivery on an already-disabled endpoint', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent(db);

		await awaitHorizon(db);
		await db.transaction((tx) => fanOut(tx));
		await db
			.update(eventEndpoint)
			.set({ enabled: false, disabledAt: new Date(), disabledReason: 'test' })
			.where(eq(eventEndpoint.id, endpointId));

		const claimed = await db.transaction((tx) => claimDeliveries(tx));

		expect(claimed).toHaveLength(0);
	});

	it('records signing_key_missing without making a request when there is no signing key', async () => {
		const server = await webhooks.serve((_request, response) => response.writeHead(200).end());
		const endpointId = await createEndpoint(db, ['certification.*'], { url: server.url });
		await emitFallbackEvent(db);

		await awaitHorizon(db);
		const claimed = await db.transaction(async (tx) => {
			await fanOut(tx);
			return claimDeliveries(tx);
		});
		const result = await deliverClaimed(db, claimed, { ...OPTIONS, signingKey: undefined });

		expect(result.failed).toBe(1);
		expect(server.requests).toHaveLength(0);
		const row = await deliveryRow(endpointId);
		// Kept, so that setting the key again sends it.
		expect(row).toMatchObject({ status: 'pending', lastError: 'signing_key_missing' });
	});

	it('refuses a destination that resolves into denied space at delivery time', async () => {
		const endpointId = await createEndpoint(db, ['certification.*'], {
			url: 'https://metadata.example.test/a'
		});
		await emitFallbackEvent(db);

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

describe('delivery to a notification channel', () => {
	it('posts to the channel and reads the outcome from the answer, not the status', async () => {
		let answer: Record<string, unknown> = { ok: true };
		const slack = await webhooks.serve((_request, response) =>
			response.writeHead(200).end(JSON.stringify(answer))
		);
		const id = await createEndpoint(db, ['certification.*'], {
			kind: 'slack',
			url: null,
			channelId: 'C0123456789'
		});
		const options = {
			...deliverOptions(slack.port),
			signingKey: undefined,
			channels: { slack: { botToken: 'xoxb-test' } },
			origins: { slack: slack.url }
		};

		await emitFallbackEvent(db);
		expect(await tick(db, options)).toMatchObject({ delivered: 1 });
		expect(slack.requests[0]!.headers.authorization).toBe('Bearer xoxb-test');
		expect(JSON.parse(slack.requests[0]!.body).channel).toBe('C0123456789');

		answer = { ok: false, error: 'not_in_channel' };
		await db.delete(eventDelivery);
		await emitFallbackEvent(db);
		expect(await tick(db, options)).toMatchObject({ failed: 1 });
		expect(await deliveryRow(id)).toMatchObject({
			status: 'pending',
			lastError: 'channel_unreachable'
		});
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
		await emitFallbackEvent(db);

		expect(await tick(db, deliverOptions(server.port))).toEqual({
			delivered: 1,
			failed: 0,
			skipped: 0
		});

		const span = spans().find((finished) => finished.name === 'event deliver');
		expectNoSensitiveAttributes(span, name, 'SECRET', '127.0.0.1');
		expect(span?.attributes['egress.endpoint_id']).toBe(endpointId);
		expect(span?.attributes['egress.action']).toBe('certification.created');
		expect(span?.attributes['egress.kind']).toBe('webhook');
		expect(span?.attributes['http.response.status_code']).toBe(204);
	});
});
