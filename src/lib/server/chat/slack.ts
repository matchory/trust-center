import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { localizePath } from '../../i18n/locale';
import { getConfig } from '../config';
import { safeEqual } from '../crypto/token';
import {
	APPROVE_ACTION,
	callSlack,
	DENY_ACTION,
	SLACK_API,
	slackWorkspace
} from '../egress/channels/slack';
import { linkWithCode, type ChatIdentity } from './accounts';
import { decideFromClick, redrawSoon } from './decide';
import { CLICK_ANSWERS, linkAnswer } from './words';
import type { Transport } from '../egress/client';
import type { Db } from '../db';

const TOLERANCE_SECONDS = 5 * 60;

export function validSlackSignature(input: {
	secret: string;
	timestamp: string | null;
	signature: string | null;
	body: Uint8Array;
	now?: Date;
}): boolean {
	const { timestamp, signature } = input;
	if (!timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
	const age = Math.abs((input.now ?? new Date()).getTime() / 1000 - Number(timestamp));
	if (age > TOLERANCE_SECONDS) return false;

	const expected = createHmac('sha256', input.secret)
		.update(`v0:${timestamp}:`)
		.update(input.body)
		.digest('hex');
	return safeEqual(`v0=${expected}`, signature);
}

const person = z.object({ id: z.string().min(1), team_id: z.string().min(1) });
const team = z.object({ id: z.string().min(1) });

const click = z.object({
	type: z.literal('block_actions'),
	team,
	user: person,
	trigger_id: z.string(),
	container: z.object({
		type: z.literal('message'),
		channel_id: z.string(),
		message_ts: z.string()
	}),
	actions: z.tuple([z.object({ action_id: z.enum([APPROVE_ACTION, DENY_ACTION]) })])
});

const submission = z.object({
	type: z.literal('view_submission'),
	team,
	user: person,
	view: z.object({
		callback_id: z.literal('link'),
		state: z.object({
			values: z.object({
				code: z.object({ code: z.object({ value: z.string().max(100).nullable() }) })
			})
		})
	})
});

const interaction = z.discriminatedUnion('type', [click, submission]);

export interface SlackAnswer {
	/** Slack's own answer format, or null for an empty 200. */
	body: object | null;
	/** What is left to do once Slack, which waits three seconds, has its answer. */
	after?: () => Promise<unknown>;
}

const plain = (text: string) => ({ type: 'plain_text', text });
const paragraph = (text: string) => ({ type: 'section', text: { type: 'mrkdwn', text } });

function linkView(): object {
	const { baseUrl, defaultLocale } = getConfig();
	const page = `${baseUrl}${localizePath('/admin/chat-account', defaultLocale)}`;
	return {
		type: 'modal',
		callback_id: 'link',
		title: plain('Connect your account'),
		submit: plain('Connect'),
		close: plain('Cancel'),
		blocks: [
			paragraph(
				`To decide from Slack, connect your Slack account once. <${page}|Get a code in the trust center> and enter it here.`
			),
			{
				type: 'input',
				block_id: 'code',
				label: plain('Code'),
				element: { type: 'plain_text_input', action_id: 'code', max_length: 100 }
			}
		]
	};
}

/** Null for a body that is none of the interactions this app causes. */
export async function answerSlack(
	db: Db,
	payload: unknown,
	transport: Transport,
	api = SLACK_API
): Promise<SlackAnswer | null> {
	const parsed = interaction.safeParse(payload);
	if (!parsed.success) return null;
	const { data } = parsed;

	const credentials = getConfig().egress.channels.slack!;
	const workspace = await slackWorkspace(credentials, transport, api);
	if (workspace === null) {
		console.error(
			JSON.stringify({ level: 'error', scope: 'chat', message: 'Slack did not name the workspace' })
		);
		return { body: null };
	}
	// Somebody from another workspace, in a channel shared with it.
	if (data.team.id !== workspace || data.user.team_id !== workspace) return { body: null };
	const who: ChatIdentity = { kind: 'slack', tenantId: data.team.id, userId: data.user.id };

	if (data.type === 'view_submission') {
		const outcome = await linkWithCode(db, who, data.view.state.values.code.code.value ?? '');
		const text = linkAnswer(outcome);
		return {
			body: outcome.ok
				? {
						response_action: 'update',
						view: {
							type: 'modal',
							title: plain('Connected'),
							close: plain('Close'),
							blocks: [{ type: 'section', text: plain(text) }]
						}
					}
				: { response_action: 'errors', errors: { code: text } }
		};
	}

	const channelId = data.container.channel_id;
	const outcome = await decideFromClick(db, {
		who,
		message: { kind: 'slack', channelId, messageId: data.container.message_ts },
		decision: data.actions[0].action_id === APPROVE_ACTION ? 'approve' : 'deny'
	});

	const call = async (method: 'views.open' | 'chat.postEphemeral', body: object) => {
		const result = await callSlack(method, body, credentials, transport, api);
		if (result.kind === 'failed') {
			console.error(
				JSON.stringify({ level: 'error', scope: 'chat', method, reason: result.reason })
			);
		}
	};

	return {
		body: null,
		after: () =>
			outcome === 'unlinked'
				? call('views.open', { trigger_id: data.trigger_id, view: linkView() })
				: Promise.all([
						redrawSoon(db),
						call('chat.postEphemeral', {
							channel: channelId,
							user: data.user.id,
							text: CLICK_ANSWERS[outcome]
						})
					])
	};
}
