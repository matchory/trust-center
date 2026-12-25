import {
	failure,
	parsedJson,
	READ_ANSWER_BYTES,
	request,
	type PostOutcome,
	type Transport
} from '../client';
import { messageFacts } from './facts';
import type { EventModel } from '../model';

export interface SlackCredentials {
	botToken: string;
}

const SLACK_API = 'https://slack.com/api';

const CREDENTIAL_ERRORS = new Set([
	'not_authed',
	'invalid_auth',
	'account_inactive',
	'token_revoked',
	'token_expired',
	'missing_scope',
	'no_permission'
]);
const CHANNEL_ERRORS = new Set([
	'channel_not_found',
	'not_in_channel',
	'is_archived',
	'restricted_action'
]);
const SERVICE_ERRORS = new Set([
	'internal_error',
	'fatal_error',
	'service_unavailable',
	'request_timeout',
	'ratelimited'
]);

/** Unescaped, a company called `<!channel>` notifies everybody in the channel. */
function escapeSlack(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// `verbatim` keeps Slack from linking addresses and channel names found in the text.
const section = (text: string) => ({
	type: 'section',
	text: { type: 'mrkdwn', text, verbatim: true }
});

export function slackMessage(channelId: string, model: EventModel) {
	const summary = escapeSlack(model.summary);
	const facts = messageFacts(model).map(
		(fact) => `${fact.title}: ${escapeSlack(fact.value).replace(/\s+/g, ' ')}`
	);

	const blocks = [section(summary)];
	if (facts.length > 0) blocks.push(section(facts.join('\n').slice(0, 2900)));
	if (model.link !== null) blocks.push(section(`<${model.link}|Open in trust center>`));

	return {
		channel: channelId,
		text: summary,
		blocks,
		unfurl_links: false,
		unfurl_media: false
	};
}

export async function postSlack(
	channelId: string,
	model: EventModel,
	credentials: SlackCredentials,
	transport: Transport,
	api = SLACK_API
): Promise<PostOutcome> {
	const result = await request({
		...transport,
		url: `${api}/chat.postMessage`,
		body: JSON.stringify(slackMessage(channelId, model)),
		contentType: 'application/json; charset=utf-8',
		headers: { authorization: `Bearer ${credentials.botToken}` },
		maxAnswerBytes: READ_ANSWER_BYTES
	});
	if (result.kind === 'failed') return result;

	const { statusCode, retryAfterSeconds } = result;
	if (statusCode < 200 || statusCode >= 300) {
		return failure('http_status', { statusCode, retryAfterSeconds });
	}

	const answer = parsedJson(result.body) as { ok?: unknown; error?: unknown } | null;
	if (answer?.ok === true) return { kind: 'delivered', statusCode };

	const error = String(answer?.error ?? '');
	if (CREDENTIAL_ERRORS.has(error)) return failure('credentials_refused');
	if (CHANNEL_ERRORS.has(error)) return failure('channel_unreachable');
	if (answer === null || SERVICE_ERRORS.has(error)) return failure('service_error');
	return failure('message_refused', { retryable: false });
}
