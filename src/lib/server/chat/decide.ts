import { and, eq } from 'drizzle-orm';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import {
	AgreementInScope,
	decideAsRequested,
	DecisionRejected,
	type Decision
} from '../access/decide';
import { getConfig } from '../config';
import { accessRequest, channelMessage, eventEndpoint, type ChannelKind } from '../db/schema';
import { claimMessages, redrawMessages } from '../egress/messages';
import { DefaultTemplateMissing, RequirementNotRenderable } from '../nda/requirements';
import { deciderFor, type ChatIdentity } from './accounts';
import type { Db } from '../db';

export interface Click {
	who: ChatIdentity;
	message: { kind: ChannelKind; channelId: string; messageId: string };
	decision: Extract<Decision, 'approve' | 'deny'>;
}

export type ClickOutcome =
	| 'approved'
	| 'denied'
	| 'unlinked'
	/** The person may not decide, or has to sign in to the console again. */
	| 'refused'
	/** The message is none of ours, or its channel no longer allows decisions. */
	| 'closed'
	| 'already_decided'
	| 'needs_console';

export async function decideFromClick(db: Db, click: Click): Promise<ClickOutcome> {
	try {
		return await db.transaction(async (tx): Promise<ClickOutcome> => {
			const decider = await deciderFor(tx, click.who);
			if (typeof decider === 'string') return decider;

			const [message] = await tx
				.select({ requestId: channelMessage.openRequestId })
				.from(channelMessage)
				.innerJoin(eventEndpoint, eq(eventEndpoint.id, channelMessage.endpointId))
				.where(
					and(
						eq(channelMessage.kind, click.message.kind),
						eq(channelMessage.channelId, click.message.channelId),
						eq(channelMessage.messageId, click.message.messageId),
						eq(eventEndpoint.channelId, channelMessage.channelId),
						eq(eventEndpoint.enabled, true),
						eq(eventEndpoint.decisions, true)
					)
				);
			if (!message) return 'closed';
			if (!message.requestId) return 'already_decided';

			const outcome = await decideAsRequested(tx, {
				requestId: message.requestId,
				staff: decider,
				decision: click.decision,
				via: click.who.kind
			});
			if (!outcome) return 'closed';
			return click.decision === 'approve' ? 'approved' : 'denied';
		});
	} catch (cause) {
		if (
			cause instanceof AgreementInScope ||
			cause instanceof DefaultTemplateMissing ||
			cause instanceof RequirementNotRenderable
		) {
			return 'needs_console';
		}
		if (cause instanceof DecisionRejected) {
			return (await stillOpen(db, click)) ? 'needs_console' : 'already_decided';
		}
		throw cause;
	}
}

async function stillOpen(db: Db, { message }: Click): Promise<boolean> {
	const [row] = await db
		.select({ status: accessRequest.status })
		.from(channelMessage)
		.innerJoin(accessRequest, eq(accessRequest.id, channelMessage.openRequestId))
		.where(
			and(
				eq(channelMessage.kind, message.kind),
				eq(channelMessage.channelId, message.channelId),
				eq(channelMessage.messageId, message.messageId)
			)
		);
	return (OPEN_REQUEST_STATUSES as readonly string[]).includes(row?.status ?? '');
}

/** What the job would do within its next tick, for the people who are looking at the message now. */
export async function redrawSoon(db: Db): Promise<void> {
	const { egress, baseUrl, defaultLocale: locale } = getConfig();
	const claimed = await db.transaction((tx) => claimMessages(tx, egress.channels));
	await redrawMessages(db, claimed, { ...egress, baseUrl, locale });
}
