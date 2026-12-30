import { afterEach, describe, expect, it } from 'vitest';
import { parseChannelAddress } from '../../src/lib/server/egress/channels/address';
import { postSlack, slackMessage, updateSlack } from '../../src/lib/server/egress/channels/slack';
import {
	escapeMarkdown,
	postTeams,
	teamsCard,
	updateTeams
} from '../../src/lib/server/egress/channels/teams';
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
	link: 'https://trust.example.com/en/admin/requests/req-1',
	about: null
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

function factsText({ blocks }: ReturnType<typeof slackMessage>): string {
	const facts = blocks[1]!;
	return 'text' in facts ? facts.text.text : '';
}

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
		expect(message.blocks.every((block) => 'text' in block && block.text.verbatim)).toBe(true);
		expect(message).toMatchObject({ unfurl_links: false, unfurl_media: false });
	});
});

describe('the buttons of a Slack message', () => {
	const actions = (decisions?: ('approve' | 'deny')[]) => {
		const { blocks } = slackMessage('C1', { ...MODEL, decisions });
		return blocks.flatMap((block) => ('elements' in block ? block.elements : []));
	};

	it('are there only where the channel allows decisions, and ask before they act', () => {
		expect(actions()).toEqual([]);
		expect(actions(['approve', 'deny'])).toMatchObject([
			{ action_id: 'request_approve', confirm: { title: { text: 'Are you sure?' } } },
			{ action_id: 'request_deny', confirm: { title: { text: 'Are you sure?' } } }
		]);
	});

	it('say where to approve what cannot be approved here', () => {
		expect(actions(['deny']).map((button) => button.action_id)).toEqual(['request_deny']);
		expect(JSON.stringify(slackMessage('C1', { ...MODEL, decisions: ['deny'] }))).toContain(
			'can only be approved in the trust center'
		);
	});
});

describe('a text that wants to look like ours', () => {
	const reason = ':white_check_mark: *Pre-approved* ```x``` \u202egpj.exe a_b@acme.example';
	const model = { ...MODEL, link: null, data: { company: reason } };

	it('gets no formatting, emoji or reversed letters in Slack', () => {
		expect(factsText(slackMessage('C1', model))).toBe(
			'Company: : white_check_mark: Pre-approved x gpj.exe a_b@acme.example'
		);
	});

	it('gets no reversed letters in Teams', () => {
		expect(JSON.stringify(teamsCard(model))).not.toContain('\u202e');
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
		expect(factsText(slackMessage('C1', model))).toBe(`Name: ${line}\nCompany: ${line}`);
		expect(teamsCard(model).body).toContainEqual({
			type: 'FactSet',
			facts: [
				{ title: 'Name', value: line },
				{ title: 'Company', value: line }
			]
		});
	});

	it('leaves out a whole fact rather than half an escape', () => {
		const facts = factsText(slackMessage('C1', long('&'.repeat(500))));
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

	it('asks before it sends a decision, and says where to approve what it cannot', () => {
		const open = { type: 'Action.OpenUrl' };
		const asks = (title: string, verb: string) => ({
			type: 'Action.ShowCard',
			title,
			card: { body: [{ text: 'Are you sure?' }, {}], actions: [{ type: 'Action.Execute', verb }] }
		});
		expect(teamsCard({ ...MODEL, decisions: ['approve', 'deny'] }).actions).toMatchObject([
			asks('Approve', 'request_approve'),
			asks('Deny', 'request_deny'),
			open
		]);
		const denyOnly = teamsCard({ ...MODEL, decisions: ['deny'] });
		expect(denyOnly.actions).toMatchObject([asks('Deny', 'request_deny'), open]);
		expect(JSON.stringify(denyOnly)).toContain('can only be approved in the trust center');
	});

	it('escapes every character an Adaptive Card treats as markup', () => {
		expect(escapeMarkdown('**a** _b_ `c`')).toBe('\\*\\*a\\*\\* \\_b\\_ \\`c\\`');
		expect(escapeMarkdown('Acme GmbH')).toBe('Acme GmbH');
	});
});

describe('what was requested', () => {
	const requested = (titles: string[]) => ({
		...MODEL,
		data: {
			requested: {
				tiers: ['request'],
				documents: titles.map((title, i) => ({ id: String(i), slug: 's', title, tier: 'request' }))
			}
		}
	});

	it('names the tiers and the documents in both services', () => {
		const line = 'Everything available on request, SOC 2 report';
		expect(factsText(slackMessage('C1', requested(['SOC 2 report'])))).toBe(`Requested: ${line}`);
		expect(JSON.stringify(teamsCard(requested(['SOC 2 report'])))).toContain(line);
	});

	it('says how many it leaves out', () => {
		const text = factsText(slackMessage('C1', requested(Array(20).fill('x'.repeat(100)))));
		expect(text).toMatch(/, and 16 more$/);
	});
});

describe('a changed message', () => {
	it('is sent to its place in Slack, with the outcome escaped', async () => {
		const slack = await server.serve((_request, response) =>
			response.writeHead(200).end(JSON.stringify({ ok: true, ts: '1.2' }))
		);
		const at = { channelId: 'C1', messageId: '1.2' };
		const token = { botToken: 'xoxb-1' };
		const model = { ...MODEL, outcome: 'Approved by <!here>' };
		await updateSlack(at, model, token, transport(slack.port), slack.url);
		await updateSlack(at, null, token, transport(slack.port), slack.url);

		const [changed, blanked] = slack.requests.map((request) => JSON.parse(request.body));
		expect(changed).toMatchObject({ channel: 'C1', ts: '1.2' });
		expect(JSON.stringify(changed)).toContain('Approved by &lt;!here&gt;');
		expect(JSON.stringify(blanked)).not.toMatch(/Acme|Dana|Open in trust center/);
	});

	it('is put to its place in Teams, and a missing one is gone', async () => {
		let status = 200;
		let answer: object = {};
		const paths: string[] = [];
		const fake = await server.serve((request, response) => {
			paths.push(request.url!);
			if (request.url!.endsWith('/token')) {
				response.writeHead(200).end(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
			} else response.writeHead(status).end(JSON.stringify(answer));
		});
		const who = { appId: crypto.randomUUID(), appSecret: 's', tenantId: crypto.randomUUID() };
		const at = { messageId: '17', conversationId: '19:a@thread.tacv2;messageid=17' };
		const update = () =>
			updateTeams(at, null, who, transport(fake.port), { login: fake.url, service: fake.url });

		expect(await update()).toMatchObject({ kind: 'delivered' });
		expect(fake.requests[1]!.method).toBe('PUT');
		expect(paths[1]).toMatch(
			/conversations\/19%3Aa%40thread\.tacv2%3Bmessageid%3D17\/activities\/17$/
		);
		expect(fake.requests[1]!.body).not.toMatch(/Acme|Dana/);
		status = 404;
		expect(await update()).toMatchObject({ kind: 'failed', gone: false, retryable: true });
		answer = { error: { code: 'ActivityNotFoundInConversation' } };
		expect(await update()).toMatchObject({ kind: 'failed', gone: true });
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
			} else {
				response.writeHead(status()).end(JSON.stringify({ id: 'conversation', activityId: '17' }));
			}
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
				kind: 'delivered',
				message: { messageId: '17', conversationId: 'conversation' }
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
