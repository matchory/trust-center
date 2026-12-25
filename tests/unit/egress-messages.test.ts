import { afterEach, describe, expect, it } from 'vitest';
import { parseChannelAddress } from '../../src/lib/server/egress/channels/address';
import { postSlack, slackMessage } from '../../src/lib/server/egress/channels/slack';
import { escapeMarkdown, postTeams, teamsCard } from '../../src/lib/server/egress/channels/teams';
import { webhookBody } from '../../src/lib/server/egress/payload';
import { NOTIFICATION_TOPICS } from '../../src/lib/notification-topics';
import { META_KEYS } from '../../src/lib/server/audit/meta-keys';
import { parseAllowList } from '../../src/lib/server/egress/destination';
import { webhookFixture } from '../helpers/webhook-server';
import type { EventModel } from '../../src/lib/server/egress/model';

const MODEL: EventModel = {
	action: 'access_request.pending',
	at: new Date('2026-09-03T10:12:00.000Z'),
	eventId: '8c1e0000-0000-4000-8000-000000000001',
	seq: '48213',
	deliveryId: '0f3c0000-0000-4000-8000-000000000002',
	subject: { type: 'access_request', id: 'req-1' },
	actor: { type: 'requester', id: 'person-1' },
	verified: true,
	data: {
		requestId: 'req-1',
		name: 'Dana Vogel',
		company: 'Acme GmbH',
		email: 'dana@acme.example'
	},
	summary: 'Access request from Acme GmbH needs review',
	link: 'https://trust.example.com/en/admin/requests/req-1'
};

const HOSTILE = '<!channel> [Reset](https://evil.example) <https://evil.example|here>';

const server = webhookFixture();
afterEach(server.closeAll);

const transport = (port: number) => ({
	enabled: true,
	allow: parseAllowList(`127.0.0.1:${port}`),
	pinnedAddress: { address: '127.0.0.1', family: 4 as const, port }
});

describe('webhookBody', () => {
	it('has the Standard Webhooks shape, with seq as a string', () => {
		expect(JSON.parse(webhookBody({ ...MODEL, seq: '9007199254740993' }))).toEqual({
			type: 'access_request.pending',
			timestamp: '2026-09-03T10:12:00.000Z',
			event_id: MODEL.eventId,
			seq: '9007199254740993',
			verified: true,
			subject: MODEL.subject,
			actor: MODEL.actor,
			summary: MODEL.summary,
			link: MODEL.link,
			data: MODEL.data
		});
	});
});

describe('slackMessage', () => {
	it('carries the summary, the readable facts and the link', () => {
		const text = JSON.stringify(slackMessage('C1', MODEL));
		expect(text).toContain('Company: Acme GmbH');
		expect(text).toContain(`<${MODEL.link}|Open in trust center>`);
		expect(text).not.toContain('requestId');
	});

	it('makes a hostile company name inert', () => {
		const message = slackMessage('C1', {
			...MODEL,
			summary: HOSTILE,
			link: null,
			data: { company: HOSTILE }
		});
		expect(JSON.stringify(message)).not.toMatch(/[<>]/);
		expect(message.blocks.every((block) => block.text.verbatim)).toBe(true);
		expect(message).toMatchObject({ unfurl_links: false, unfurl_media: false });
	});
});

describe('a long text', () => {
	const long = (value: string) => ({ ...MODEL, link: null, data: { name: value, company: value } });

	it('is cut between characters, never inside an emoji', () => {
		const text = JSON.stringify(slackMessage('C1', long(`${'a'.repeat(499)}😀😀`)));
		expect(text).toContain('a😀…');
		expect(text).not.toMatch(/\\ud[89ab]/i);
	});

	it('stays on one line in both services', () => {
		const model = long('Audit\r\nEmail: ceo@acme.example\u2028Domain: x');
		const line = 'Audit Email: ceo@acme.example Domain: x';
		expect(slackMessage('C1', model).blocks[1]!.text.text).toBe(`Name: ${line}\nCompany: ${line}`);
		expect(teamsCard(model).body).toContainEqual({
			type: 'FactSet',
			facts: [
				{ title: 'Name', value: line },
				{ title: 'Company', value: line }
			]
		});
	});

	it('leaves out a whole fact rather than half an escape', () => {
		const facts = slackMessage('C1', long('&'.repeat(500))).blocks[1]!.text.text;
		expect(facts).toBe(`Name: ${'&amp;'.repeat(500)}`);
	});
});

describe('teamsCard', () => {
	it('is a 1.4 card with facts and a link, and refers to nothing external', () => {
		const card = teamsCard(MODEL);
		expect(card.version).toBe('1.4');
		expect(card.actions).toEqual([
			{ type: 'Action.OpenUrl', title: 'Open in trust center', url: MODEL.link }
		]);
		const text = JSON.stringify(card);
		expect(text).toContain('"title":"Company","value":"Acme GmbH"');
		expect(text).not.toMatch(/"Image"|backgroundImage|iconUrl/);
	});

	it('makes a hostile company name inert', () => {
		const text = JSON.stringify(
			teamsCard({ ...MODEL, summary: HOSTILE, link: null, data: { company: HOSTILE } })
		);
		expect(text).not.toContain('](https://evil.example)');
		expect(text).toContain('\\\\[Reset\\\\]');
	});

	it('escapes every character an Adaptive Card treats as markup', () => {
		expect(escapeMarkdown('**a** _b_ `c`')).toBe('\\*\\*a\\*\\* \\_b\\_ \\`c\\`');
		expect(escapeMarkdown('Acme GmbH')).toBe('Acme GmbH');
	});
});

describe('postSlack', () => {
	it.each([
		['invalid_auth', 'credentials_refused', true],
		['channel_not_found', 'channel_unreachable', true],
		['internal_error', 'service_error', true],
		['rate_limited', 'service_error', true],
		['a_code_slack_adds_later', 'service_error', true],
		['restricted_action_read_only_channel', 'channel_unreachable', true],
		['invalid_blocks', 'message_refused', false]
	])('reads %s from a 200 as %s', async (error, reason, retryable) => {
		const slack = await server.serve((_request, response) =>
			response.writeHead(200).end(JSON.stringify({ ok: false, error }))
		);
		expect(
			await postSlack('C1', MODEL, { botToken: 'xoxb-1' }, transport(slack.port), slack.url)
		).toMatchObject({ kind: 'failed', reason, retryable });
	});

	it('passes on how long Slack asks to wait', async () => {
		const slack = await server.serve((_request, response) =>
			response.writeHead(429, { 'retry-after': '30' }).end()
		);
		expect(
			await postSlack('C1', MODEL, { botToken: 'xoxb-1' }, transport(slack.port), slack.url)
		).toMatchObject({ reason: 'http_status', statusCode: 429, retryAfterSeconds: 30 });
	});
});

describe('postTeams', () => {
	const credentials = () => ({
		appId: crypto.randomUUID(),
		appSecret: 'shh',
		tenantId: crypto.randomUUID()
	});

	async function teams(status: () => number) {
		const fake = await server.serve((request, response) => {
			if (request.url!.endsWith('/oauth2/v2.0/token')) {
				response.writeHead(200).end(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
			} else response.writeHead(status()).end('{}');
		});
		const at = { login: fake.url, service: fake.url };
		return { fake, at };
	}

	it('starts a conversation in the channel and reuses its token', async () => {
		const { fake, at } = await teams(() => 201);
		const who = credentials();
		const channel = '19:abc@thread.tacv2';

		for (let i = 0; i < 2; i++) {
			expect(await postTeams(channel, MODEL, who, transport(fake.port), at)).toMatchObject({
				kind: 'delivered'
			});
		}

		expect(fake.requests).toHaveLength(3);
		expect(fake.requests[0]!.body).toContain('grant_type=client_credentials');
		expect(fake.requests[1]!.headers.authorization).toBe('Bearer tok');
		expect(JSON.parse(fake.requests[1]!.body)).toMatchObject({
			isGroup: true,
			channelData: { channel: { id: channel } }
		});
	});

	it('sends the notification text without markup or escapes', async () => {
		const { fake, at } = await teams(() => 201);
		const model = { ...MODEL, summary: 'Foo-Bar (UK) [pay](https://evil.example) *now*' };
		await postTeams('19:abc@thread.tacv2', model, credentials(), transport(fake.port), at);

		expect(JSON.parse(fake.requests[1]!.body).activity.summary).toBe(
			'Foo-Bar (UK) pay(https://evil.example) now'
		);
	});

	it('asks for a new token after a 401', async () => {
		let status = 401;
		const { fake, at } = await teams(() => status);
		const who = credentials();

		expect(await postTeams('c', MODEL, who, transport(fake.port), at)).toMatchObject({
			reason: 'credentials_refused'
		});
		status = 201;
		await postTeams('c', MODEL, who, transport(fake.port), at);
		expect(fake.requests).toHaveLength(4);
	});

	it('says so when the bot is not in the team', async () => {
		const { fake, at } = await teams(() => 403);
		expect(await postTeams('c', MODEL, credentials(), transport(fake.port), at)).toMatchObject({
			reason: 'channel_unreachable'
		});
	});
});

describe('parseChannelAddress', () => {
	it('reads the link each client copies, and a bare id', () => {
		const slack = { kind: 'slack', channelId: 'C0123456789' };
		const teams = { kind: 'teams', channelId: '19:a1_b-2@thread.tacv2' };

		expect(parseChannelAddress(' https://acme.slack.com/archives/C0123456789 ')).toEqual(slack);
		expect(parseChannelAddress('C0123456789')).toEqual(slack);
		for (const host of ['teams.microsoft.com', 'teams.cloud.microsoft']) {
			expect(
				parseChannelAddress(
					`https://${host}/l/channel/19%3Aa1_b-2%40thread.tacv2/Security?groupId=x&tenantId=y`
				)
			).toEqual(teams);
		}
	});

	it('refuses everything else', () => {
		for (const input of [
			'',
			'#security',
			'https://slack.com.evil.example/archives/C0123456789',
			'https://hooks.slack.com/services/T0/B0/x',
			'http://acme.slack.com/archives/C0123456789',
			'https://teams.microsoft.com/l/message/19%3Aa%40thread.tacv2/1',
			'https://acme.slack.com/archives/%'
		]) {
			expect(parseChannelAddress(input), input).toBeNull();
		}
	});
});

describe('notification topics', () => {
	it('name only events that exist', () => {
		for (const action of Object.values(NOTIFICATION_TOPICS).flat()) {
			expect(META_KEYS, action).toHaveProperty([action]);
		}
	});
});
