import { failure, postEvent, type PostOutcome } from './client';
import { postSlack, updateSlack, type SlackCredentials } from './channels/slack';
import { postTeams, updateTeams, type TeamsCredentials } from './channels/teams';
import { webhookBody } from './payload';
import { webhookHeaders } from './secret';
import type { ChannelKind, EndpointKind } from '../db/schema';
import type { AllowEntry, LookupAll } from './destination';
import type { EventModel } from './model';

export interface ChannelCredentials {
	slack?: SlackCredentials;
	teams?: TeamsCredentials;
}

export type Destination = { id: string } & (
	| { kind: 'webhook'; url: string; secretVersion: number }
	| { kind: ChannelKind; channelId: string; decisions: boolean }
);

/** Which address a row holds is `event_endpoint_address_check`'s to enforce. */
export function destinationOf(row: {
	id: string;
	kind: EndpointKind;
	url: string | null;
	channelId: string | null;
	secretVersion: number;
	decisions: boolean;
}): Destination {
	const { id, kind, secretVersion, decisions } = row;
	return kind === 'webhook'
		? { id, kind, url: row.url!, secretVersion }
		: { id, kind, channelId: row.channelId!, decisions };
}

/** Whether this deployment can tell that a click comes from the service. */
export function acceptsClicks(channels: ChannelCredentials, kind: ChannelKind): boolean {
	return kind === 'slack'
		? channels.slack?.signingSecret !== undefined
		: channels.teams !== undefined;
}

export interface SendOptions {
	enabled: boolean;
	allow: readonly AllowEntry[];
	signingKey: string | undefined;
	channels: ChannelCredentials;
	lookup?: LookupAll;
	/** Set by tests only: where the chat services answer. */
	origins?: { slack?: string; teamsLogin?: string; teamsService?: string };
}

export async function sendEvent(
	to: Destination,
	model: EventModel,
	options: SendOptions
): Promise<PostOutcome> {
	const transport = { enabled: options.enabled, allow: options.allow, lookup: options.lookup };

	switch (to.kind) {
		case 'webhook': {
			if (options.signingKey === undefined) return failure('signing_key_missing');
			const body = webhookBody(model);
			return postEvent({
				...transport,
				url: to.url,
				body,
				contentType: 'application/json',
				headers: webhookHeaders({
					messageId: model.deliveryId,
					endpointId: to.id,
					secretVersion: to.secretVersion,
					signingKey: options.signingKey,
					body
				})
			});
		}
		case 'slack': {
			const { slack } = options.channels;
			if (!slack) return failure('credentials_missing');
			return postSlack(to.channelId, model, slack, transport, options.origins?.slack);
		}
		case 'teams': {
			const { teams } = options.channels;
			if (!teams) return failure('credentials_missing');
			return postTeams(to.channelId, model, teams, transport, {
				login: options.origins?.teamsLogin,
				service: options.origins?.teamsService
			});
		}
	}
}

export async function updateMessage(
	at: { kind: ChannelKind; channelId: string; messageId: string; conversationId: string | null },
	model: EventModel | null,
	options: SendOptions
): Promise<PostOutcome> {
	const transport = { enabled: options.enabled, allow: options.allow, lookup: options.lookup };
	const { slack, teams } = options.channels;

	if (at.kind === 'slack') {
		if (!slack) return failure('credentials_missing');
		return updateSlack(at, model, slack, transport, options.origins?.slack);
	}
	if (!teams) return failure('credentials_missing');
	return updateTeams(
		{ messageId: at.messageId, conversationId: at.conversationId! },
		model,
		teams,
		transport,
		{ login: options.origins?.teamsLogin, service: options.origins?.teamsService }
	);
}
