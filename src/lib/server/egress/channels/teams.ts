import {
	failure,
	parsedJson,
	READ_ANSWER_BYTES,
	request,
	type Failure,
	type PostOutcome,
	type Transport
} from '../client';
import { messageFacts } from './facts';
import type { EventModel } from '../model';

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

/** Kept at 1.4: a newer card fails to render on some Teams clients. */
export function teamsCard(model: EventModel): Record<string, unknown> {
	const facts = messageFacts(model).map((fact) => ({
		title: fact.title,
		value: escapeMarkdown(fact.value)
	}));

	return {
		type: 'AdaptiveCard',
		$schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
		version: '1.4',
		body: [
			{ type: 'TextBlock', text: escapeMarkdown(model.summary), wrap: true, weight: 'Bolder' },
			...(facts.length > 0 ? [{ type: 'FactSet', facts }] : [])
		],
		...(model.link !== null
			? { actions: [{ type: 'Action.OpenUrl', title: 'Open in trust center', url: model.link }] }
			: {})
	};
}

/** Shown in notifications, where an escape might appear as typed: markup is left out instead. */
const plainText = (value: string) => value.replace(/[\\[\]*_`~<>|]/g, '');

function teamsConversation(channelId: string, tenantId: string, model: EventModel) {
	return {
		isGroup: true,
		tenantId,
		channelData: { channel: { id: channelId }, tenant: { id: tenantId } },
		activity: {
			type: 'message',
			summary: plainText(model.summary),
			attachments: [
				{ contentType: 'application/vnd.microsoft.card.adaptive', content: teamsCard(model) }
			]
		}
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
	const access = await accessToken(credentials, transport, login);
	if (!('token' in access)) return access;

	const result = await request({
		...transport,
		url: `${service}/v3/conversations`,
		body: JSON.stringify(teamsConversation(channelId, credentials.tenantId, model)),
		contentType: 'application/json; charset=utf-8',
		headers: { authorization: `Bearer ${access.token}` }
	});
	if (result.kind === 'failed') return result;

	const { statusCode, retryAfterSeconds } = result;
	if (statusCode >= 200 && statusCode < 300) return { kind: 'delivered', statusCode };
	if (statusCode === 401) {
		tokens.delete(tokenKey(credentials));
		return failure('credentials_refused', { statusCode });
	}
	if (statusCode === 403 || statusCode === 404) {
		return failure('channel_unreachable', { statusCode });
	}
	if (statusCode === 400 || statusCode === 413) {
		return failure('message_refused', { statusCode, retryable: false });
	}
	return failure('http_status', { statusCode, retryAfterSeconds });
}
