import { z } from 'zod';
import { getConfig } from '../config';
import { DECISION_VERBS, escapeMarkdown, teamsCard } from '../egress/channels/teams';
import { waitingModel } from '../egress/messages';
import { linkPage, linkWithCode, type ChatIdentity } from './accounts';
import { decideFromClick, redrawSoon, type Click } from './decide';
import { CLICK_ANSWERS, connectedAs, linkAnswer } from './words';
import type { Db } from '../db';

const LINK_VERB = 'link';

const invoke = z.object({
	type: z.literal('invoke'),
	name: z.literal('adaptiveCard/action'),
	from: z.object({ id: z.string().min(1).max(300) }),
	conversation: z.object({ id: z.string().max(500), tenantId: z.string().optional() }),
	channelData: z.object({ tenant: z.object({ id: z.string() }).optional() }).optional(),
	replyToId: z.string().optional(),
	value: z.object({
		action: z.object({
			verb: z.enum([DECISION_VERBS.approve, DECISION_VERBS.deny, LINK_VERB]),
			data: z.object({ code: z.string().max(100).optional() }).nullish()
		})
	})
});

export interface TeamsAnswer {
	body: object;
	after?: () => Promise<unknown>;
}

const message = (text: string): TeamsAnswer => ({
	body: { statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: text }
});

const card = (value: object): TeamsAnswer => ({
	body: { statusCode: 200, type: 'application/vnd.microsoft.card.adaptive', value }
});

const textBlock = (text: string) => ({ type: 'TextBlock', text, wrap: true });

const linkCard = (problem?: string) => ({
	type: 'AdaptiveCard',
	$schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
	version: '1.4',
	body: [
		{ ...textBlock('Connect your account'), weight: 'Bolder' },
		textBlock(
			'To decide from Teams, connect your Teams account once. Get a code in the trust center and enter it here.'
		),
		...(problem ? [{ ...textBlock(problem), color: 'Attention' }] : []),
		{ type: 'Input.Text', id: 'code', label: 'Code', maxLength: 100 }
	],
	actions: [
		{ type: 'Action.Execute', title: 'Connect', verb: LINK_VERB },
		{ type: 'Action.OpenUrl', title: 'Get a code', url: linkPage() }
	]
});

/** Every message this app posts starts a thread, whose id the conversation names. */
function clickedMessage(
	conversationId: string,
	replyToId: string | undefined
): Click['message'] | null {
	const [, channelId, messageId] = /^([^;]+);messageid=(\d+)$/.exec(conversationId) ?? [];
	if (!channelId || !messageId) return null;
	if (replyToId !== undefined && replyToId !== messageId) return null;
	return { kind: 'teams', channelId, messageId };
}

/** Null for an activity that is none of the clicks this app causes. */
export async function answerTeams(db: Db, activity: unknown): Promise<TeamsAnswer | null> {
	const parsed = invoke.safeParse(activity);
	if (!parsed.success) return null;
	const { from, conversation, channelData, replyToId, value } = parsed.data;

	const { egress, baseUrl, defaultLocale: locale } = getConfig();
	const { tenantId } = egress.channels.teams!;
	const tenants = [conversation.tenantId, channelData?.tenant?.id].filter((id) => id !== undefined);
	if (tenants.length === 0 || tenants.some((id) => id.toLowerCase() !== tenantId.toLowerCase())) {
		return message(CLICK_ANSWERS.refused);
	}
	const who: ChatIdentity = { kind: 'teams', tenantId: tenantId.toLowerCase(), userId: from.id };

	const at = clickedMessage(conversation.id, replyToId);
	if (!at) return message(CLICK_ANSWERS.closed);

	const { verb, data } = value.action;
	if (verb === LINK_VERB) {
		const outcome = await linkWithCode(db, who, data?.code ?? '');
		if (!outcome.ok) return card(linkCard(linkAnswer(outcome)));
		const model = await waitingModel(db, at, { baseUrl, locale });
		return model
			? card(teamsCard({ ...model, outcome: connectedAs(outcome.name) }))
			: message(connectedAs(escapeMarkdown(outcome.name)));
	}

	const decision = verb === DECISION_VERBS.approve ? 'approve' : 'deny';
	const outcome = await decideFromClick(db, { who, message: at, decision });
	return outcome === 'unlinked'
		? card(linkCard())
		: { ...message(CLICK_ANSWERS[outcome]), after: () => redrawSoon(db) };
}
