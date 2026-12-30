import { and, count, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	eventDelivery,
	eventEndpoint,
	eventEndpointFilter,
	staffUser
} from '../../src/lib/server/db/schema';
import { streamHead } from '../../src/lib/server/audit/stream';
import { parseAllowList } from '../../src/lib/server/egress/destination';
import {
	bumpSecretVersion,
	createChannel,
	createEndpoint,
	deleteEndpoint,
	getChannel,
	getEndpoint,
	listChannels,
	listEndpoints,
	sendTestEvent,
	revealEndpointSecret,
	setEndpointEnabled,
	updateChannel,
	updateEndpoint
} from '../../src/lib/server/egress/endpoints';
import {
	createEndpoint as seedEndpointRow,
	deliverOptions,
	webhookFixture
} from '../helpers/egress';

let db: Db;
let close: () => Promise<void>;
let actor: { staffUserId: string; ip: string | null };

// `createEndpoint` reads `getConfig()` when its options are omitted.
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
		EVENT_SIGNING_KEY: 'k'.repeat(32)
	});

	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));

	const [staff] = await db
		.insert(staffUser)
		.values({
			oidcSub: `admin-${crypto.randomUUID()}`,
			email: 'admin@example.test',
			name: 'Endpoint Admin',
			role: 'admin'
		})
		.returning({ id: staffUser.id });
	actor = { staffUserId: staff!.id, ip: '198.51.100.1' };
});

afterAll(async () => {
	await db.delete(eventEndpoint);
	await db.delete(staffUser).where(eq(staffUser.id, actor.staffUserId));
	await close();
});

beforeEach(async () => {
	await db.delete(eventEndpoint);
});

const webhook = webhookFixture();

afterEach(async () => {
	await webhook.closeAll();
});

// `audit_id` is not a foreign key, so no `audit_event` rows are needed.
function eventDeliveryFixture(endpointId: string) {
	return sql`
		INSERT INTO event_delivery (endpoint_id, audit_seq, audit_id)
		VALUES (${endpointId}::uuid, 9001, gen_random_uuid()),
		       (${endpointId}::uuid, 9002, gen_random_uuid()),
		       (${endpointId}::uuid, 9003, gen_random_uuid())
	`;
}

const VALID = {
	name: 'Ops automation',
	url: 'https://hooks.example.test/webhook/abc',
	patterns: ['access_request.pending', 'access_grant.revoked']
};

describe('createEndpoint', () => {
	it('creates the endpoint with its filters and an audit event', async () => {
		const id = await createEndpoint(db, VALID, actor);

		const detail = await getEndpoint(db, id);
		expect(detail?.name).toBe(VALID.name);
		expect(detail?.patterns.sort()).toEqual([...VALID.patterns].sort());

		const [event] = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, id));
		expect(event?.action).toBe('event_endpoint.created');
		expect(event?.actorType).toBe('staff');
		expect(event?.actorId).toBe(actor.staffUserId);
		expect(event?.subjectType).toBe('event_endpoint');
		// A receiver's URL can carry a secret.
		expect(JSON.stringify(event?.meta)).not.toContain('hooks.example.test');
	});

	it('starts the cursor at the newest event rather than at zero', async () => {
		const before = await streamHead(db);
		const id = await createEndpoint(db, VALID, actor);

		const [row] = await db
			.select({ xid: eventEndpoint.cursorXid, seq: eventEndpoint.cursorSeq })
			.from(eventEndpoint)
			.where(eq(eventEndpoint.id, id));

		expect(before.xid).toBeGreaterThan(0n);
		expect(row?.xid).toBeGreaterThanOrEqual(before.xid);
		expect(
			await db.execute(
				sql`SELECT 1 FROM audit_event_xid WHERE xid = ${row!.xid} AND seq = ${row!.seq}`
			)
		).toHaveLength(1);
	});

	it('refuses an invalid URL, an unsupported scheme and a malformed pattern', async () => {
		await expect(
			createEndpoint(db, { ...VALID, url: 'https://u:p@x.test/a' }, actor)
		).rejects.toThrow();
		await expect(
			createEndpoint(db, { ...VALID, url: 'file:///etc/passwd' }, actor)
		).rejects.toThrow();
		await expect(
			createEndpoint(db, { ...VALID, patterns: ['*.approved'] }, actor)
		).rejects.toThrow();
	});

	it('refuses a webhook when no signing key is configured', async () => {
		await expect(createEndpoint(db, VALID, actor, { signingKey: undefined })).rejects.toMatchObject(
			{ field: 'signing_key' }
		);
	});
});

describe('updateEndpoint', () => {
	it('replaces the filter set and writes one audit event', async () => {
		const id = await createEndpoint(db, VALID, actor);
		await updateEndpoint(db, id, { ...VALID, patterns: ['document.downloaded'] }, actor);

		const detail = await getEndpoint(db, id);
		expect(detail?.patterns).toEqual(['document.downloaded']);

		const [row] = await db
			.select({ n: count() })
			.from(auditEvent)
			.where(and(eq(auditEvent.action, 'event_endpoint.updated'), eq(auditEvent.subjectId, id)));
		expect(Number(row?.n)).toBe(1);
	});
});

describe('setEndpointEnabled', () => {
	it('clears disabled_at and disabled_reason when re-enabled', async () => {
		const id = await createEndpoint(db, VALID, actor);
		await setEndpointEnabled(
			db,
			'webhook',
			id,
			{ enabled: false, reason: 'paused by an operator' },
			actor
		);

		let [row] = await db.select().from(eventEndpoint).where(eq(eventEndpoint.id, id));
		expect(row?.enabled).toBe(false);
		expect(row?.disabledReason).toBe('paused by an operator');

		await setEndpointEnabled(db, 'webhook', id, { enabled: true }, actor);
		[row] = await db.select().from(eventEndpoint).where(eq(eventEndpoint.id, id));
		expect(row?.enabled).toBe(true);
		expect(row?.disabledAt).toBeNull();
		expect(row?.disabledReason).toBeNull();
	});

	it('jumps the cursor and terminates the backlog when re-enabled with skipBacklog', async () => {
		const id = await createEndpoint(db, VALID, actor);
		await db.execute(eventDeliveryFixture(id));
		await setEndpointEnabled(db, 'webhook', id, { enabled: false, reason: 'paused' }, actor);

		const before = await streamHead(db);
		await setEndpointEnabled(db, 'webhook', id, { enabled: true, skipBacklog: true }, actor);

		const [row] = await db
			.select({ xid: eventEndpoint.cursorXid })
			.from(eventEndpoint)
			.where(eq(eventEndpoint.id, id));
		expect(row?.xid).toBeGreaterThanOrEqual(before.xid);

		const rows = await db
			.select({ status: eventDelivery.status })
			.from(eventDelivery)
			.where(eq(eventDelivery.endpointId, id));
		expect(rows).toHaveLength(3);
		expect(rows.every((entry) => entry.status === 'skipped')).toBe(true);
	});

	it('leaves the backlog pending when re-enabled to catch up', async () => {
		const id = await createEndpoint(db, VALID, actor);
		await db.execute(eventDeliveryFixture(id));
		await setEndpointEnabled(db, 'webhook', id, { enabled: false, reason: 'paused' }, actor);
		await setEndpointEnabled(db, 'webhook', id, { enabled: true }, actor);

		const rows = await db
			.select({ status: eventDelivery.status })
			.from(eventDelivery)
			.where(eq(eventDelivery.endpointId, id));
		expect(rows.every((entry) => entry.status === 'pending')).toBe(true);
	});
});

describe('what is waiting', () => {
	const NEXT = sql`now() + interval '20 hours'`;

	async function waiting(id: string) {
		await db.insert(eventDelivery).values({
			endpointId: id,
			auditSeq: 1n,
			auditId: crypto.randomUUID(),
			attempts: 9,
			nextAttemptAt: NEXT,
			lastError: 'network'
		});
	}
	async function delivery(id: string) {
		const [row] = await db
			.select({
				attempts: eventDelivery.attempts,
				due: sql<boolean>`${eventDelivery.nextAttemptAt} <= now()`
			})
			.from(eventDelivery)
			.where(eq(eventDelivery.endpointId, id));
		return row;
	}

	it('is sent at once when the endpoint is enabled with its backlog', async () => {
		const id = await createEndpoint(db, VALID, actor);
		await waiting(id);
		await setEndpointEnabled(db, 'webhook', id, { enabled: false }, actor);
		expect(await delivery(id)).toEqual({ attempts: 9, due: false });

		await setEndpointEnabled(db, 'webhook', id, { enabled: true }, actor);
		expect(await delivery(id)).toEqual({ attempts: 0, due: true });
	});

	it('is sent at once when the address changes, and not when only the name does', async () => {
		const id = await createEndpoint(db, VALID, actor);
		await waiting(id);

		await updateEndpoint(db, id, { ...VALID, name: 'Renamed' }, actor);
		expect(await delivery(id)).toEqual({ attempts: 9, due: false });

		await updateEndpoint(db, id, { ...VALID, url: 'https://new.example.test/hook' }, actor);
		expect(await delivery(id)).toEqual({ attempts: 0, due: true });
	});

	it('includes what was given up on since the failures began, but not a refused message', async () => {
		const id = await createEndpoint(db, VALID, actor);
		const failed = (auditSeq: bigint, lastError: string, hoursAgo: number) => ({
			endpointId: id,
			auditSeq,
			auditId: crypto.randomUUID(),
			status: 'failed',
			attempts: 10,
			lastError,
			nextAttemptAt: new Date(Date.now() - hoursAgo * 3_600_000)
		});
		await db
			.insert(eventDelivery)
			.values([
				failed(1n, 'network', 200),
				failed(2n, 'network', 20),
				failed(3n, 'message_refused', 20)
			] as (typeof eventDelivery.$inferInsert)[]);
		await db
			.update(eventEndpoint)
			.set({ failingSince: new Date(Date.now() - 121 * 3_600_000) })
			.where(eq(eventEndpoint.id, id));

		await setEndpointEnabled(db, 'webhook', id, { enabled: false }, actor);
		await setEndpointEnabled(db, 'webhook', id, { enabled: true }, actor);

		const rows = await db
			.select({ seq: eventDelivery.auditSeq, status: eventDelivery.status })
			.from(eventDelivery)
			.where(eq(eventDelivery.endpointId, id))
			.orderBy(eventDelivery.auditSeq);
		expect(rows).toEqual([
			{ seq: 1n, status: 'failed' },
			{ seq: 2n, status: 'pending' },
			{ seq: 3n, status: 'failed' }
		]);
	});

	it('says why it has not arrived', async () => {
		const id = await createEndpoint(db, VALID, actor);
		await waiting(id);
		expect((await getEndpoint(db, id))?.lastOutcome).toEqual({
			status: 'pending',
			statusCode: null,
			reason: 'network'
		});
	});
});

describe('bumpSecretVersion', () => {
	it('increments the version so the previous secret stays valid for the overlap', async () => {
		const id = await createEndpoint(db, VALID, actor);
		expect(await bumpSecretVersion(db, id, actor)).toBe(2);
		expect(await bumpSecretVersion(db, id, actor)).toBe(3);
	});
});

describe('deleteEndpoint', () => {
	it('removes the endpoint, its filters and its deliveries, and audits it', async () => {
		const id = await createEndpoint(db, VALID, actor);
		await db.execute(eventDeliveryFixture(id));

		await deleteEndpoint(db, 'webhook', id, actor);

		expect(await getEndpoint(db, id)).toBeUndefined();
		const filters = await db
			.select()
			.from(eventEndpointFilter)
			.where(eq(eventEndpointFilter.endpointId, id));
		expect(filters).toHaveLength(0);
		const [event] = await db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.action, 'event_endpoint.deleted'), eq(auditEvent.subjectId, id)));
		expect(event?.subjectId).toBe(id);
	});
});

describe('listEndpoints', () => {
	it('reports the host only, never the full URL, plus the pending depth', async () => {
		const id = await createEndpoint(db, VALID, actor);
		await db.execute(eventDeliveryFixture(id));

		const [summary] = await listEndpoints(db);
		expect(summary?.host).toBe('hooks.example.test');
		expect(JSON.stringify(summary)).not.toContain('/webhook/abc');
		expect(summary?.pendingDepth).toBe(3);
	});

	// The 200 goes in before the 503 on purpose: Postgres returns tied rows in insertion order here,
	// so swapped, a query without `id DESC` would pass.
	it('reports the newest delivery per endpoint, breaking a created_at tie on id', async () => {
		const busy = await seedEndpointRow(db, [], { name: 'busy' });
		const quiet = await seedEndpointRow(db, [], { name: 'quiet' });

		await db.execute(sql`
			INSERT INTO event_delivery
				(id, endpoint_id, audit_seq, audit_id, status, last_status_code, created_at)
			VALUES
				(gen_random_uuid(), ${busy}::uuid, 9101, gen_random_uuid(), 'failed', 500,
				 '2026-01-01T00:00:00.000001Z'),
				('00000000-0000-4000-8000-000000000000', ${busy}::uuid, 9102, gen_random_uuid(),
				 'delivered', 200, '2026-01-01T00:00:00.000002Z'),
				('ffffffff-ffff-4fff-bfff-ffffffffffff', ${busy}::uuid, 9103, gen_random_uuid(),
				 'failed', 503, '2026-01-01T00:00:00.000002Z'),
				(gen_random_uuid(), ${quiet}::uuid, 9104, gen_random_uuid(), 'delivered', 204,
				 '2025-12-31T00:00:00Z')
		`);

		const byName = new Map((await listEndpoints(db)).map((summary) => [summary.name, summary]));
		expect(byName.get('busy')?.lastOutcome).toEqual({
			status: 'failed',
			statusCode: 503,
			reason: null
		});
		expect(byName.get('quiet')?.lastOutcome).toEqual({
			status: 'delivered',
			statusCode: 204,
			reason: null
		});
	});
});

// A real socket that must never be reached: a test send that skips the checks is an SSRF probe.
describe('sendTestEvent', () => {
	it('refuses a destination that resolves into a denied range, without connecting', async () => {
		const server = await webhook.serve((_request, response) => {
			response.writeHead(200);
			response.end();
		});
		const id = await seedEndpointRow(db, [], {
			name: 'metadata',
			url: server.url
		});

		const outcome = await sendTestEvent(db, 'webhook', id, {
			signingKey: 'k'.repeat(32),
			allow: parseAllowList(`127.0.0.1:${server.port}`),
			// The URL's host is allow-listed; what is classified is the address DNS returns.
			lookup: async () => [{ address: '169.254.169.254', family: 4 }]
		});

		expect(outcome).toEqual({ statusCode: null, reason: 'destination_denied' });
		expect(server.requests).toHaveLength(0);
	});

	it('refuses a port the validator does not permit, without connecting', async () => {
		const server = await webhook.serve((_request, response) => {
			response.writeHead(200);
			response.end();
		});
		const id = await seedEndpointRow(db, [], {
			name: 'odd port',
			url: server.url
		});

		const outcome = await sendTestEvent(db, 'webhook', id, {
			signingKey: 'k'.repeat(32),
			allow: [],
			lookup: async () => [{ address: '10.1.2.3', family: 4 }]
		});

		expect(outcome).toEqual({ statusCode: null, reason: 'url' });
		expect(server.requests).toHaveLength(0);
	});

	it('sends nothing when the kill switch is off', async () => {
		const server = await webhook.serve((_request, response) => {
			response.writeHead(200);
			response.end();
		});
		const id = await seedEndpointRow(db, [], {
			name: 'reachable',
			url: server.url
		});

		const outcome = await sendTestEvent(db, 'webhook', id, {
			signingKey: 'k'.repeat(32),
			allow: parseAllowList(`127.0.0.1:${server.port}`),
			enabled: false,
			lookup: async () => [{ address: '10.1.2.3', family: 4 }]
		});

		expect(outcome).toEqual({ statusCode: null, reason: 'egress_disabled' });
		expect(server.requests).toHaveLength(0);
	});

	it('delivers inline when the destination passes, writing no delivery row', async () => {
		const server = await webhook.serve((_request, response) => {
			response.writeHead(204);
			response.end();
		});
		const id = await seedEndpointRow(db, [], {
			name: 'reachable',
			url: server.url
		});

		const outcome = await sendTestEvent(db, 'webhook', id, {
			signingKey: 'k'.repeat(32),
			allow: parseAllowList(`127.0.0.1:${server.port}`),
			lookup: async () => [{ address: '10.1.2.3', family: 4 }]
		});

		expect(outcome).toEqual({ statusCode: 204, reason: null });
		expect(server.requests).toHaveLength(1);
		expect(JSON.parse(server.requests[0]!.body).type).toBe('egress.test');
		const rows = await db.select().from(eventDelivery).where(eq(eventDelivery.endpointId, id));
		expect(rows).toHaveLength(0);
	});
});

describe('revealEndpointSecret', () => {
	it('shows the secret as the Standard Webhooks libraries take it', async () => {
		const id = await createEndpoint(db, VALID, actor);
		const outcome = await revealEndpointSecret(db, id);
		if (!('secret' in outcome)) throw new Error('no secret');

		expect(outcome.secret).toMatch(/^whsec_/);
		expect(Buffer.from(outcome.secret.slice('whsec_'.length), 'base64')).toHaveLength(32);
	});
});

describe('notification channels', () => {
	const SLACK = {
		signingKey: undefined,
		channels: { slack: { botToken: 'xoxb-test' } }
	};
	const CHANNEL = {
		name: 'Security',
		channel: 'https://acme.slack.com/archives/C0123456789',
		topics: ['requests_waiting', 'nonsense'],
		decisions: false
	};

	it('needs no signing key, and is no webhook', async () => {
		const id = await createChannel(db, CHANNEL, actor, SLACK);

		expect(await getChannel(db, id)).toMatchObject({
			kind: 'slack',
			channelId: 'C0123456789',
			topics: ['requests_waiting']
		});
		expect(await getEndpoint(db, id)).toBeUndefined();
		expect(await listEndpoints(db)).toEqual([]);
		expect(await listChannels(db)).toHaveLength(1);

		const [event] = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, id));
		expect(event).toMatchObject({
			action: 'notification_channel.created',
			subjectType: 'notification_channel'
		});
	});

	it('refuses a service without credentials and anything but a channel link', async () => {
		await expect(
			createChannel(db, { ...CHANNEL, channel: '19:abc_def@thread.tacv2' }, actor, SLACK)
		).rejects.toMatchObject({ field: 'credentials' });
		await expect(
			createChannel(db, { ...CHANNEL, channel: 'https://hooks.slack.com/x' }, actor, SLACK)
		).rejects.toMatchObject({ field: 'channel' });
	});

	it('takes decisions only from a service that can report clicks, and records the switch', async () => {
		const deciding = { ...CHANNEL, decisions: true };
		await expect(createChannel(db, deciding, actor, SLACK)).rejects.toMatchObject({
			field: 'decisions'
		});
		const signingSecret = 's'.repeat(32);
		const id = await createChannel(db, deciding, actor, {
			...SLACK,
			channels: { slack: { botToken: 'xoxb-test', signingSecret } }
		});
		expect(await getChannel(db, id)).toMatchObject({ decisions: true });
		const [event] = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, id));
		expect(event!.meta).toMatchObject({ decisions: true });
	});

	it('is not reachable through the webhook functions, nor a webhook through the channel ones', async () => {
		const channel = await createChannel(db, CHANNEL, actor, SLACK);
		const hook = await createEndpoint(db, VALID, actor);

		await expect(deleteEndpoint(db, 'webhook', channel, actor)).rejects.toMatchObject({
			field: 'id'
		});
		await expect(updateChannel(db, hook, CHANNEL, actor, SLACK)).rejects.toMatchObject({
			field: 'id'
		});
		await expect(bumpSecretVersion(db, channel, actor)).rejects.toMatchObject({ field: 'id' });
	});

	it('sends a test message to Slack and to Teams', async () => {
		const service = await webhook.serve((request, response) => {
			const token = request.url!.endsWith('/token');
			response
				.writeHead(token ? 200 : 201)
				.end(JSON.stringify(token ? { access_token: 'tok', expires_in: 3600 } : { ok: true }));
		});
		const options = {
			...deliverOptions(service.port),
			signingKey: undefined,
			channels: {
				slack: { botToken: 'xoxb-test' },
				teams: { appId: crypto.randomUUID(), appSecret: 'shh', tenantId: crypto.randomUUID() }
			},
			origins: { slack: service.url, teamsLogin: service.url, teamsService: service.url }
		};
		const slack = await seedEndpointRow(db, [], {
			kind: 'slack',
			url: null,
			channelId: 'C0123456789'
		});
		const teams = await seedEndpointRow(db, [], {
			kind: 'teams',
			url: null,
			channelId: '19:abc@thread.tacv2'
		});

		for (const id of [slack, teams]) {
			expect(await sendTestEvent(db, 'channel', id, options)).toEqual({
				statusCode: 201,
				reason: null
			});
			expect(service.requests.at(-1)!.body).toContain(`/admin/settings/channels/${id}`);
		}
		expect(service.requests.at(-1)!.body).toContain('19:abc@thread.tacv2');

		expect(await sendTestEvent(db, 'channel', slack, { ...options, channels: {} })).toEqual({
			statusCode: null,
			reason: 'credentials_missing'
		});
		await expect(sendTestEvent(db, 'webhook', slack, options)).rejects.toMatchObject({
			field: 'id'
		});
	});
});
