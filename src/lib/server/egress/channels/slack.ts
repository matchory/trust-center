import {
	failure,
	parsedJson,
	READ_ANSWER_BYTES,
	request,
	type PostOutcome,
	type Transport
} from '../client';
import { APPROVE_ELSEWHERE, CONFIRM_TEXT, ERASED_TEXT, messageFacts, oneLine } from './facts';
import type { ChatDecision, EventModel } from '../model';

export interface SlackCredentials {
	botToken: string;
	/** Set when Slack may report clicks. */
	signingSecret?: string;
}

export const SLACK_API = 'https://slack.com/api';

const CREDENTIAL_ERRORS = new Set([
	'not_authed',
	'invalid_auth',
	'account_inactive',
	'token_revoked',
	'token_expired',
	'missing_scope',
	'no_permission',
	'not_allowed_token_type',
	'access_denied'
]);
const CHANNEL_ERRORS = new Set([
	'channel_not_found',
	'not_in_channel',
	'is_archived',
	'restricted_action',
	'restricted_action_read_only_channel'
]);
const MESSAGE_ERRORS = new Set([
	'invalid_blocks',
	'invalid_blocks_format',
	'msg_blocks_too_long',
	'msg_too_long',
	'no_text',
	'cant_update_message',
	'edit_window_closed',
	'expired_trigger_id'
]);

/**
 * Unescaped, a company called `<!channel>` notifies everybody in the channel. Slack has no escape for
 * its formatting or for `:emoji:`, so those marks are taken out.
 */
function escapeSlack(value: string): string {
	return oneLine(value)
		.replace(/[*~`]/g, '')
		.replace(/:(?=[\w+'-]+:)/g, ': ')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

/** Slack refuses a section above 3000 characters. */
const MAX_SECTION = 3000;

// `verbatim` keeps Slack from linking addresses and channel names found in the text.
const section = (text: string) => ({
	type: 'section',
	text: { type: 'mrkdwn', text, verbatim: true }
});

export const APPROVE_ACTION = 'request_approve';
export const DENY_ACTION = 'request_deny';

const plain = (text: string) => ({ type: 'plain_text', text });

const BUTTONS = {
	approve: { action_id: APPROVE_ACTION, label: 'Approve', style: 'primary' },
	deny: { action_id: DENY_ACTION, label: 'Deny', style: 'danger' }
} as const;

function button(decision: ChatDecision) {
	const { action_id, label, style } = BUTTONS[decision];
	return {
		type: 'button',
		action_id,
		style,
		text: plain(label),
		confirm: {
			title: plain('Are you sure?'),
			text: plain(CONFIRM_TEXT[decision]),
			confirm: plain(label),
			deny: plain('Cancel'),
			style
		}
	};
}

function decisionBlocks(decisions: readonly ChatDecision[]) {
	if (decisions.length === 0) return [];
	return [
		...(decisions.includes('approve') ? [] : [section(APPROVE_ELSEWHERE)]),
		{ type: 'actions', elements: decisions.map(button) }
	];
}

export function slackMessage(channelId: string, model: EventModel) {
	const summary = escapeSlack(model.summary);
	const facts = messageFacts(model)
		.map((fact) => `${fact.title}: ${escapeSlack(fact.value)}`)
		.reduce((text, line) => {
			const longer = text === '' ? line : `${text}\n${line}`;
			return longer.length > MAX_SECTION ? text : longer;
		}, '');

	const blocks = [section(summary)];
	if (model.outcome) blocks.push(section(escapeSlack(model.outcome)));
	if (facts !== '') blocks.push(section(facts));
	if (model.link !== null) blocks.push(section(`<${model.link}|Open in trust center>`));

	return {
		channel: channelId,
		text: summary,
		blocks: [...blocks, ...decisionBlocks(model.decisions ?? [])],
		unfurl_links: false,
		unfurl_media: false
	};
}

const blankMessage = (channelId: string) => ({
	channel: channelId,
	text: ERASED_TEXT,
	blocks: [section(ERASED_TEXT)]
});

export async function postSlack(
	channelId: string,
	model: EventModel,
	credentials: SlackCredentials,
	transport: Transport,
	api = SLACK_API
): Promise<PostOutcome> {
	return callSlack('chat.postMessage', slackMessage(channelId, model), credentials, transport, api);
}

/** A null model leaves nothing of the message but that it was erased. */
export async function updateSlack(
	at: { channelId: string; messageId: string },
	model: EventModel | null,
	credentials: SlackCredentials,
	transport: Transport,
	api = SLACK_API
): Promise<PostOutcome> {
	const content = model ? slackMessage(at.channelId, model) : blankMessage(at.channelId);
	return callSlack('chat.update', { ...content, ts: at.messageId }, credentials, transport, api);
}

const workspaces = new Map<string, string>();

/** The workspace the bot token belongs to, or null when Slack does not say. */
export async function slackWorkspace(
	{ botToken }: SlackCredentials,
	transport: Transport,
	api = SLACK_API
): Promise<string | null> {
	const known = workspaces.get(botToken);
	if (known) return known;

	const result = await slackRequest('auth.test', {}, botToken, transport, api);
	const answer =
		result.kind === 'failed'
			? null
			: (parsedJson(result.body) as { ok?: unknown; team_id?: unknown } | null);
	if (answer?.ok !== true || typeof answer.team_id !== 'string') return null;
	workspaces.set(botToken, answer.team_id);
	return answer.team_id;
}

const slackRequest = (
	method: string,
	body: object,
	botToken: string,
	transport: Transport,
	api: string
) =>
	request({
		...transport,
		url: `${api}/${method}`,
		body: JSON.stringify(body),
		contentType: 'application/json; charset=utf-8',
		headers: { authorization: `Bearer ${botToken}` },
		maxAnswerBytes: READ_ANSWER_BYTES
	});

export async function callSlack(
	method: 'chat.postMessage' | 'chat.update' | 'chat.postEphemeral' | 'views.open',
	body: object,
	credentials: SlackCredentials,
	transport: Transport,
	api: string
): Promise<PostOutcome> {
	const result = await slackRequest(method, body, credentials.botToken, transport, api);
	if (result.kind === 'failed') return result;

	const { statusCode, retryAfterSeconds } = result;
	if (statusCode < 200 || statusCode >= 300) {
		return failure('http_status', { statusCode, retryAfterSeconds });
	}

	const answer = parsedJson(result.body) as {
		ok?: unknown;
		error?: unknown;
		ts?: unknown;
	} | null;
	if (answer?.ok === true) {
		return {
			kind: 'delivered',
			statusCode,
			...(typeof answer.ts === 'string' && {
				message: { messageId: answer.ts, conversationId: null }
			})
		};
	}

	const error = String(answer?.error ?? '');
	if (CREDENTIAL_ERRORS.has(error)) return failure('credentials_refused');
	if (CHANNEL_ERRORS.has(error)) return failure('channel_unreachable');
	if (error === 'message_not_found') {
		return failure('message_refused', { retryable: false, gone: true });
	}
	if (MESSAGE_ERRORS.has(error)) return failure('message_refused', { retryable: false });
	// Slack adds error codes, and most of the others pass: an unknown one is tried again.
	return failure('service_error');
}
