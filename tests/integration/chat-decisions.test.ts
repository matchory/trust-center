import { createHmac } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setRequestTiers } from '../../src/lib/server/access/scope';
import { endStaffAccess } from '../../src/lib/server/auth/session';
import { endColleagueAccess } from '../../src/lib/server/auth/signed-in';
import { createLinkCode, linkWithCode } from '../../src/lib/server/chat/accounts';
import { decideFromClick } from '../../src/lib/server/chat/decide';
import { answerSlack, validSlackSignature } from '../../src/lib/server/chat/slack';
import { answerTeams } from '../../src/lib/server/chat/teams';
import { recordEvent } from '../../src/lib/server/audit';
import { enrichEvent } from '../../src/lib/server/egress/enrich';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	accessGrant,
	accessGrantDocument,
	accessRequest,
	accessRequestDocument,
	auditEvent,
	channelMessage,
	chatAccount,
	chatLinkCode,
	eventEndpoint,
	rateLimit,
	staffUser
} from '../../src/lib/server/db/schema';
import { useTestConfig } from '../helpers/config';
import { createEndpoint, deliverOptions, webhookFixture } from '../helpers/egress';
import { seedDocument, seedRequest, seedRequester, seedStaff } from '../setup/fixtures';

const SECRET = 's'.repeat(32);
const TENANT = '6f9619ff-8b86-4d11-b42d-00c04fc964ff';
useTestConfig({
	EVENT_EGRESS_ENABLED: 'true',
	SLACK_BOT_TOKEN: 'xoxb-test',
	SLACK_SIGNING_SECRET: SECRET,
	TEAMS_APP_ID: crypto.randomUUID(),
	TEAMS_APP_SECRET: 'secret',
	TEAMS_TENANT_ID: TENANT
});

let db: Db;
let close: () => Promise<void>;
let staffId: string;
let endpointId: string;
let documentId: string;
const servers = webhookFixture();
const CHANNEL = 'C0123456789';
const who = { kind: 'slack', tenantId: 'T1', userId: 'U1' } as const;

beforeAll(async () => {
	({ db, close } = createDb(process.env.TEST_DATABASE_URL!));
	documentId = await seedDocument(db, {
		slug: `chat-${crypto.randomUUID().slice(0, 8)}`,
		tier: 'request'
	});
});

beforeEach(async () => {
	await db.delete(rateLimit);
	await db.delete(chatAccount);
	await db.delete(chatLinkCode);
	await db.delete(channelMessage);
	await db.delete(eventEndpoint);
	staffId = await seedStaff(db);
	await signedIn(new Date());
	endpointId = await createEndpoint(db, [], {
		kind: 'slack',
		url: null,
		channelId: CHANNEL,
		decisions: true
	});
});

afterAll(async () => {
	await servers.closeAll();
	await db.delete(channelMessage);
	await db.delete(eventEndpoint);
	await close();
});

const signedIn = (lastLoginAt: Date | null) =>
	db.update(staffUser).set({ lastLoginAt }).where(eq(staffUser.id, staffId));

async function link(as: { kind: 'slack'; tenantId: string; userId: string } = who) {
	const { code } = await createLinkCode(db, staffId);
	return linkWithCode(db, as, code);
}

let count = 0;
async function waiting(tier?: 'nda') {
	const requesterId = await seedRequester(db);
	const requestId = await seedRequest(db, { requesterId });
	if (tier) await setRequestTiers(db, requestId, [tier]);
	else await db.insert(accessRequestDocument).values({ requestId, documentId });
	const messageId = `1767000000.${String(++count).padStart(6, '0')}`;
	await db.insert(channelMessage).values({
		endpointId,
		kind: 'slack',
		channelId: CHANNEL,
		messageId,
		auditSeq: 1n,
		requesterId,
		openRequestId: requestId
	});
	const click = (decision: 'approve' | 'deny') =>
		decideFromClick(db, {
			who,
			message: { kind: 'slack', channelId: CHANNEL, messageId },
			decision
		});
	return { requestId, messageId, click };
}

const statusOf = async (id: string) =>
	(await db.select().from(accessRequest).where(eq(accessRequest.id, id)))[0]!.status;

const eventsOn = (subjectId: string) =>
	db.select().from(auditEvent).where(eq(auditEvent.subjectId, subjectId)).orderBy(auditEvent.seq);

describe('a click', () => {
	it('approves exactly what was requested, in the name of the person and via Slack', async () => {
		await link();
		const { requestId, click } = await waiting();
		expect(await click('approve')).toBe('approved');

		const [grant] = await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId));
		const documents = await db
			.select({ id: accessGrantDocument.documentId })
			.from(accessGrantDocument)
			.where(eq(accessGrantDocument.grantId, grant!.id));
		expect(documents).toEqual([{ id: documentId }]);
		const event = (await eventsOn(requestId)).find((e) => e.action === 'access_request.approved');
		expect(event).toMatchObject({ actorType: 'staff', actorId: staffId, ip: null, ua: null });
		expect(event!.meta).toMatchObject({ via: 'slack', documentCount: 1 });
	});

	it('denies, and a second click changes nothing', async () => {
		await link();
		const { requestId, click } = await waiting();
		expect(await click('deny')).toBe('denied');
		const before = await eventsOn(requestId);
		expect(await click('approve')).toBe('already_decided');
		expect(await statusOf(requestId)).toBe('denied');
		expect(await eventsOn(requestId)).toEqual(before);
	});

	it('decides once when two arrive together', async () => {
		await link();
		const { requestId, click } = await waiting();
		const outcomes = await Promise.all([click('approve'), click('approve')]);
		expect(outcomes.sort()).toEqual(['already_decided', 'approved']);
		expect(
			await db.select().from(accessGrant).where(eq(accessGrant.requestId, requestId))
		).toHaveLength(1);
	});

	it('leaves what needs an agreement to the console, but can deny it', async () => {
		await link();
		const { requestId, click } = await waiting('nda');
		expect(await click('approve')).toBe('needs_console');
		expect(await statusOf(requestId)).toBe('pending');
		expect(await click('deny')).toBe('denied');
	});

	it.each([
		['is not linked', async () => void (await db.delete(chatAccount)), 'unlinked'],
		[
			'is disabled',
			() => db.update(staffUser).set({ disabledAt: new Date() }).where(eq(staffUser.id, staffId)),
			'refused'
		],
		[
			'lost the role',
			() => db.update(staffUser).set({ role: 'contributor' }).where(eq(staffUser.id, staffId)),
			'refused'
		],
		['has not signed in lately', () => signedIn(new Date('2020-01-01')), 'refused']
	])('is refused when the person %s', async (_case, change, outcome) => {
		await link();
		const { requestId, click } = await waiting();
		await change();
		expect(await click('approve')).toBe(outcome);
		expect(await statusOf(requestId)).toBe('pending');
	});

	it.each([
		['no longer decides', { decisions: false }],
		['is off', { enabled: false, disabledAt: new Date() }],
		['posts elsewhere now', { channelId: 'C9999999999' }]
	])('is refused when the channel %s', async (_case, change) => {
		await link();
		const { requestId, click } = await waiting();
		await db.update(eventEndpoint).set(change).where(eq(eventEndpoint.id, endpointId));
		expect(await click('approve')).toBe('closed');
		expect(await statusOf(requestId)).toBe('pending');
	});

	it('is refused on a message this app did not post', async () => {
		await link();
		await waiting();
		const message = { kind: 'slack', channelId: CHANNEL, messageId: '1.1' } as const;
		expect(await decideFromClick(db, { who, message, decision: 'approve' })).toBe('closed');
	});
});

describe('linking', () => {
	it('spends a code once, and records whose account it is', async () => {
		const { code } = await createLinkCode(db, staffId);
		expect(await linkWithCode(db, who, code.toLowerCase())).toMatchObject({ ok: true });
		expect(await linkWithCode(db, { ...who, userId: 'U2' }, code)).toEqual({
			ok: false,
			reason: 'code'
		});
		const [account] = await db.select().from(chatAccount);
		expect(account).toMatchObject({ ...who, staffUserId: staffId });
		expect(await eventsOn(account!.id)).toMatchObject([
			{ action: 'chat_account.linked', actorId: staffId, meta: { kind: 'slack' } }
		]);
	});

	it('takes neither an expired code nor one that was replaced', async () => {
		const { code: replaced } = await createLinkCode(db, staffId);
		const { code } = await createLinkCode(db, staffId);
		expect(await linkWithCode(db, who, replaced)).toMatchObject({ ok: false });
		await db.update(chatLinkCode).set({ expiresAt: new Date(Date.now() - 1000) });
		expect(await linkWithCode(db, who, code)).toMatchObject({ ok: false });
		expect(await db.select().from(chatAccount)).toEqual([]);
	});

	it('stops guessing after ten tries', async () => {
		for (let i = 0; i < 10; i++) await linkWithCode(db, who, 'WRONG');
		expect(await link()).toEqual({ ok: false, reason: 'throttled' });
	});

	it('moves an account to the person who proves to hold it, and keeps one for each', async () => {
		await link();
		await link({ ...who, userId: 'U2' });
		expect(await db.select().from(chatAccount)).toMatchObject([{ userId: 'U2' }]);

		staffId = await seedStaff(db);
		await signedIn(new Date());
		await link({ ...who, userId: 'U2' });
		expect(await db.select().from(chatAccount)).toMatchObject([{ staffUserId: staffId }]);
	});

	it('ends with the access of the person, and so does a code they still hold', async () => {
		await link();
		const { code } = await createLinkCode(db, staffId);
		const admin = await seedStaff(db, 'admin');
		await endStaffAccess(db, { staffId, byStaffId: admin });
		expect(await db.select().from(chatAccount)).toEqual([]);
		expect(await linkWithCode(db, who, code)).toMatchObject({ ok: false });
		const later = await createLinkCode(db, staffId);
		await signedIn(new Date());
		expect(await endColleagueAccess(db, { staffId, byStaffId: admin, origin: {} })).toBe(true);
		expect(await linkWithCode(db, who, later.code)).toMatchObject({ ok: false });
		const unlinked = await db
			.select()
			.from(auditEvent)
			.where(and(eq(auditEvent.action, 'chat_account.unlinked'), eq(auditEvent.actorId, admin)));
		expect(unlinked).toHaveLength(1);
	});
});

describe('the buttons of a message', () => {
	it('come with the message of a new request, and not with the one about a question', async () => {
		const requesterId = await seedRequester(db);
		const requestId = await seedRequest(db, { requesterId, status: 'info_requested' });
		await db.insert(accessRequestDocument).values({ requestId, documentId });
		for (const action of ['access_request.pending', 'access_request.info_requested'] as const) {
			await recordEvent(db, {
				action,
				actor: { type: 'staff', id: staffId },
				subjectType: 'access_request',
				subjectId: requestId
			});
		}
		const context = { baseUrl: 'https://trust.example.com', locale: 'en' };
		const about = [];
		for (const event of await eventsOn(requestId)) {
			const enriched = await enrichEvent(db, event, context);
			about.push(enriched.kind === 'skip' ? null : enriched.model.about);
		}
		expect(about).toMatchObject([
			{ openRequestId: requestId, decisions: ['approve', 'deny'] },
			{ openRequestId: null, decisions: [] }
		]);
	});
});

describe('what Slack sends', () => {
	const body = Buffer.from('payload=%7B%7D');
	const now = new Date('2026-12-29T12:00:00Z');
	const at = (seconds: number) => String(now.getTime() / 1000 + seconds);
	const sign = (timestamp: string, secret = SECRET) =>
		`v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex')}`;
	const valid = (over: Partial<Parameters<typeof validSlackSignature>[0]>) =>
		validSlackSignature({
			secret: SECRET,
			timestamp: at(0),
			signature: sign(at(0)),
			body,
			now,
			...over
		});

	it('counts only with our signature over this body, at most five minutes old', () => {
		expect(valid({})).toBe(true);
		expect(valid({ timestamp: at(-299), signature: sign(at(-299)) })).toBe(true);
		expect(valid({ timestamp: at(-301), signature: sign(at(-301)) })).toBe(false);
		expect(valid({ timestamp: at(301), signature: sign(at(301)) })).toBe(false);
		expect(valid({ timestamp: at(-1) })).toBe(false);
		expect(valid({ body: Buffer.from('payload=%7B1%7D') })).toBe(false);
		expect(valid({ signature: sign(at(0), 'x'.repeat(32)) })).toBe(false);
		expect(valid({ signature: null })).toBe(false);
		expect(valid({ timestamp: null })).toBe(false);
	});

	const clicked = (messageId: string, team = 'T1') => ({
		type: 'block_actions',
		team: { id: 'T1' },
		user: { id: 'U1', team_id: team },
		trigger_id: '1.2.abc',
		container: { type: 'message', channel_id: CHANNEL, message_ts: messageId },
		actions: [{ action_id: 'request_approve' }]
	});

	async function slackServer() {
		const server = await servers.serve((_request, response) =>
			response.writeHead(200).end(JSON.stringify({ ok: true, ts: '1.1', team_id: 'T1' }))
		);
		const transport = deliverOptions(server.port);
		return { server, transport };
	}

	it('asks somebody unknown for a code, and decides nothing', async () => {
		const { server, transport } = await slackServer();
		const { requestId, messageId } = await waiting();
		const answer = await answerSlack(db, clicked(messageId), transport, server.url);
		expect(answer!.body).toBeNull();
		await answer!.after!();
		expect(JSON.parse(server.requests.at(-1)!.body)).toMatchObject({
			trigger_id: '1.2.abc',
			view: { callback_id: 'link' }
		});
		expect(await statusOf(requestId)).toBe('pending');
	});

	it('ignores somebody from another workspace, linked or not', async () => {
		const { server, transport } = await slackServer();
		await link({ ...who, tenantId: 'T2' });
		await link();
		const { requestId, messageId } = await waiting();
		for (const click of [
			clicked(messageId, 'T2'),
			{ ...clicked(messageId, 'T2'), team: { id: 'T2' } }
		]) {
			expect(await answerSlack(db, click, transport, server.url)).toEqual({ body: null });
		}
		expect(await statusOf(requestId)).toBe('pending');
	});

	it('links with the code typed into its window', async () => {
		const { server, transport } = await slackServer();
		const submitted = (value: string) => ({
			type: 'view_submission',
			team: { id: 'T1' },
			user: { id: 'U1', team_id: 'T1' },
			view: { callback_id: 'link', state: { values: { code: { code: { value } } } } }
		});
		expect(await answerSlack(db, submitted('nope'), transport, server.url)).toMatchObject({
			body: { response_action: 'errors' }
		});
		const { code } = await createLinkCode(db, staffId);
		expect(await answerSlack(db, submitted(code), transport, server.url)).toMatchObject({
			body: { response_action: 'update' }
		});
		expect(await db.select().from(chatAccount)).toMatchObject([who]);
	});

	it('is ignored when it is anything else', async () => {
		const { transport } = await slackServer();
		for (const payload of [{}, null, { type: 'shortcut' }, { ...clicked('1.1'), actions: [] }]) {
			expect(await answerSlack(db, payload, transport)).toBeNull();
		}
	});
});

describe('what Teams sends', () => {
	const channelId = '19:abc@thread.tacv2';
	const messageId = '1767000000001';
	const activity = (verb: string, over: Record<string, unknown> = {}, data?: object) => ({
		type: 'invoke',
		name: 'adaptiveCard/action',
		from: { id: '29:user' },
		conversation: { id: `${channelId};messageid=${messageId}`, tenantId: TENANT },
		channelData: { tenant: { id: TENANT } },
		replyToId: messageId,
		value: { action: { type: 'Action.Execute', verb, data } },
		...over
	});
	const text = async (sent: object) => JSON.stringify((await answerTeams(db, sent))!.body);

	async function posted() {
		const requesterId = await seedRequester(db);
		const requestId = await seedRequest(db, { requesterId });
		await db.insert(accessRequestDocument).values({ requestId, documentId });
		await recordEvent(db, {
			action: 'access_request.pending',
			actor: { type: 'requester', id: requesterId },
			subjectType: 'access_request',
			subjectId: requestId
		});
		const [event] = await eventsOn(requestId);
		await db
			.update(eventEndpoint)
			.set({ kind: 'teams', channelId })
			.where(eq(eventEndpoint.id, endpointId));
		await db.insert(channelMessage).values({
			endpointId,
			kind: 'teams',
			channelId,
			messageId,
			conversationId: `${channelId};messageid=${messageId}`,
			auditSeq: event!.seq,
			requesterId,
			openRequestId: requestId
		});
		return requestId;
	}

	it('asks for a code first, then shows the message again and takes the decision', async () => {
		const requestId = await posted();
		expect(await text(activity('request_approve'))).toContain('Input.Text');
		expect(await statusOf(requestId)).toBe('pending');

		expect(await text(activity('link', {}, { code: 'nope' }))).toContain('wrong or has expired');
		const { code } = await createLinkCode(db, staffId);
		const linked = await text(activity('link', {}, { code }));
		expect(linked).toContain('You are connected as An Approver');
		expect(linked).toContain('request_approve');

		expect(await text(activity('request_approve'))).toContain('You approved this request');
		expect(await statusOf(requestId)).toBe('approved');
		const event = (await eventsOn(requestId)).find((e) => e.action === 'access_request.approved');
		expect(event!.meta).toMatchObject({ via: 'teams' });
	});

	it.each([
		['another tenant', { conversation: { id: 'x', tenantId: 'other' } }],
		['a tenant it contradicts', { channelData: { tenant: { id: 'other' } } }],
		['no tenant at all', { conversation: { id: 'x' }, channelData: {} }]
	])('refuses a click from %s', async (_case, over) => {
		const requestId = await posted();
		const { code } = await createLinkCode(db, staffId);
		await answerTeams(db, activity('link', {}, { code }));
		expect(await text(activity('request_approve', over))).toContain('does not allow this');
		expect(await statusOf(requestId)).toBe('pending');
	});

	it('refuses a click on a card that is not where the conversation says', async () => {
		const requestId = await posted();
		const { code } = await createLinkCode(db, staffId);
		await answerTeams(db, activity('link', {}, { code }));
		for (const over of [
			{ replyToId: '1' },
			{ conversation: { id: channelId, tenantId: TENANT } },
			{ conversation: { id: `${channelId};messageid=2`, tenantId: TENANT }, replyToId: '2' }
		]) {
			expect(await text(activity('request_approve', over))).toContain('no longer accepts');
		}
		expect(await statusOf(requestId)).toBe('pending');
	});

	it('ignores every other activity', async () => {
		for (const sent of [null, {}, { type: 'message', text: 'hi' }, activity('other')]) {
			expect(await answerTeams(db, sent)).toBeNull();
		}
	});
});
