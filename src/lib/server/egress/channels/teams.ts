import {
	failure,
	parsedJson,
	READ_ANSWER_BYTES,
	request,
	type Failure,
	type PostOutcome,
	type Transport
} from '../client';
import { APPROVE_ELSEWHERE, CONFIRM_TEXT, ERASED_TEXT, messageFacts, oneLine } from './facts';
import type { ChatDecision, EventModel } from '../model';

export interface TeamsCredentials {
	appId: string;
	appSecret: string;
	tenantId: string;
}

const TEAMS_LOGIN = 'https://login.microsoftonline.com';
/** The address Microsoft documents for messages a bot starts itself. */
const TEAMS_SERVICE = 'https://smba.trafficmanager.net/teams';

const REFRESH_MARGIN_MS = 5 * 60_000;

/** Unescaped, a company name from the public form could plant a phishing link. */
export function escapeMarkdown(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/[[\]()*_`~#>|-]/g, (match) => `\\${match}`);
}

export const DECISION_VERBS = {
	approve: 'request_approve',
	deny: 'request_deny'
} as const satisfies Record<ChatDecision, string>;

const LABELS = { approve: 'Approve', deny: 'Deny' } as const;

/** The first click only unfolds the question, in the client: nothing is sent until the second. */
const confirmedAction = (decision: ChatDecision) => ({
	type: 'Action.ShowCard',
	title: LABELS[decision],
	card: {
		type: 'AdaptiveCard',
		body: [
			{ type: 'TextBlock', text: 'Are you sure?', weight: 'Bolder' },
			{ type: 'TextBlock', text: CONFIRM_TEXT[decision], wrap: true }
		],
		actions: [
			{
				type: 'Action.Execute',
				title: LABELS[decision],
				verb: DECISION_VERBS[decision],
				style: decision === 'approve' ? 'positive' : 'destructive'
			}
		]
	}
});

/** Kept at 1.4: a newer card fails to render on some Teams clients. */
export function teamsCard(model: EventModel): Record<string, unknown> {
	const facts = messageFacts(model).map((fact) => ({
		title: fact.title,
		value: escapeMarkdown(fact.value)
	}));
	const decisions = model.decisions ?? [];
	const actions = [
		...decisions.map(confirmedAction),
		...(model.link !== null
			? [{ type: 'Action.OpenUrl', title: 'Open in trust center', url: model.link }]
			: [])
	];

	return {
		type: 'AdaptiveCard',
		$schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
		version: '1.4',
		body: [
			{
				type: 'TextBlock',
				text: escapeMarkdown(oneLine(model.summary)),
				wrap: true,
				weight: 'Bolder'
			},
			...(model.outcome
				? [{ type: 'TextBlock', text: escapeMarkdown(model.outcome), wrap: true }]
				: []),
			...(facts.length > 0 ? [{ type: 'FactSet', facts }] : []),
			...(decisions.length > 0 && !decisions.includes('approve')
				? [{ type: 'TextBlock', text: APPROVE_ELSEWHERE, wrap: true }]
				: [])
		],
		...(actions.length > 0 && { actions })
	};
}

/** Shown in notifications, where an escape might appear as typed: markup is left out instead. */
const plainText = (value: string) => value.replace(/[\\[\]*_`~<>|]/g, '');

const cardMessage = (summary: string, content: Record<string, unknown>) => ({
	type: 'message',
	summary,
	attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content }]
});

const eventMessage = (model: EventModel) => cardMessage(plainText(model.summary), teamsCard(model));

const blankMessage = () =>
	cardMessage(ERASED_TEXT, {
		type: 'AdaptiveCard',
		$schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
		version: '1.4',
		body: [{ type: 'TextBlock', text: ERASED_TEXT, wrap: true }]
	});

function teamsConversation(channelId: string, tenantId: string, model: EventModel) {
	return {
		isGroup: true,
		tenantId,
		channelData: { channel: { id: channelId }, tenant: { id: tenantId } },
		activity: eventMessage(model)
	};
}

const tokens = new Map<string, { token: string; expiresAt: number }>();
const tokenKey = ({ tenantId, appId }: TeamsCredentials) => `${tenantId}:${appId}`;

async function accessToken(
	credentials: TeamsCredentials,
	transport: Transport,
	login: string
): Promise<{ token: string } | Failure> {
	const key = tokenKey(credentials);
	const cached = tokens.get(key);
	if (cached && cached.expiresAt > Date.now()) return { token: cached.token };

	const result = await request({
		...transport,
		url: `${login}/${encodeURIComponent(credentials.tenantId)}/oauth2/v2.0/token`,
		body: new URLSearchParams({
			grant_type: 'client_credentials',
			client_id: credentials.appId,
			client_secret: credentials.appSecret,
			scope: 'https://api.botframework.com/.default'
		}).toString(),
		contentType: 'application/x-www-form-urlencoded',
		headers: {},
		maxAnswerBytes: READ_ANSWER_BYTES
	});
	if (result.kind === 'failed') return result;

	const { statusCode, retryAfterSeconds } = result;
	if (statusCode === 429 || statusCode >= 500) {
		return failure('http_status', { statusCode, retryAfterSeconds });
	}

	const answer = parsedJson(result.body) as { access_token?: unknown; expires_in?: unknown } | null;
	if (statusCode !== 200 || typeof answer?.access_token !== 'string') {
		return failure('credentials_refused', { statusCode });
	}

	const lifetimeMs = (Number(answer.expires_in) || 0) * 1000;
	tokens.set(key, {
		token: answer.access_token,
		expiresAt: Date.now() + lifetimeMs - REFRESH_MARGIN_MS
	});
	return { token: answer.access_token };
}

export async function postTeams(
	channelId: string,
	model: EventModel,
	credentials: TeamsCredentials,
	transport: Transport,
	{ login = TEAMS_LOGIN, service = TEAMS_SERVICE } = {}
): Promise<PostOutcome> {
	return callTeams(
		{
			method: 'POST',
			url: `${service}/v3/conversations`,
			body: teamsConversation(channelId, credentials.tenantId, model)
		},
		credentials,
		transport,
		login
	);
}

/** A null model leaves nothing of the message but that it was erased. */
export async function updateTeams(
	at: { messageId: string; conversationId: string },
	model: EventModel | null,
	credentials: TeamsCredentials,
	transport: Transport,
	{ login = TEAMS_LOGIN, service = TEAMS_SERVICE } = {}
): Promise<PostOutcome> {
	const conversation = encodeURIComponent(at.conversationId);
	return callTeams(
		{
			method: 'PUT',
			url: `${service}/v3/conversations/${conversation}/activities/${encodeURIComponent(at.messageId)}`,
			body: model ? eventMessage(model) : blankMessage()
		},
		credentials,
		transport,
		login
	);
}

async function callTeams(
	call: { method: 'POST' | 'PUT'; url: string; body: object },
	credentials: TeamsCredentials,
	transport: Transport,
	login: string
): Promise<PostOutcome> {
	const access = await accessToken(credentials, transport, login);
	if (!('token' in access)) return access;

	const result = await request({
		...transport,
		method: call.method,
		url: call.url,
		body: JSON.stringify(call.body),
		contentType: 'application/json; charset=utf-8',
		headers: { authorization: `Bearer ${access.token}` },
		maxAnswerBytes: READ_ANSWER_BYTES
	});
	if (result.kind === 'failed') return result;

	const { statusCode, retryAfterSeconds } = result;
	if (statusCode >= 200 && statusCode < 300) {
		const answer = parsedJson(result.body) as { id?: unknown; activityId?: unknown } | null;
		return {
			kind: 'delivered',
			statusCode,
			...(typeof answer?.id === 'string' &&
				typeof answer.activityId === 'string' && {
					message: { messageId: answer.activityId, conversationId: answer.id }
				})
		};
	}
	if (statusCode === 401) {
		tokens.delete(tokenKey(credentials));
		return failure('credentials_refused', { statusCode });
	}
	// Every other 404 may pass, and an erased person's message must not be forgotten for one.
	const refusal = parsedJson(result.body) as { error?: { code?: unknown } } | null;
	if (statusCode === 404 && /^(Activity|Message)NotFound/.test(String(refusal?.error?.code))) {
		return failure('message_refused', { statusCode, retryable: false, gone: true });
	}
	if (statusCode === 403 || statusCode === 404) {
		return failure('channel_unreachable', { statusCode });
	}
	if (statusCode === 400 || statusCode === 413) {
		return failure('message_refused', { statusCode, retryable: false });
	}
	return failure('http_status', { statusCode, retryAfterSeconds });
}
