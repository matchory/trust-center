import { CHANNEL_KINDS, type EndpointKind } from '../db/schema';

export const FAMILIES = {
	webhook: { kinds: ['webhook'], subject: 'event_endpoint', page: '/admin/settings/integrations' },
	channel: {
		kinds: CHANNEL_KINDS,
		subject: 'notification_channel',
		page: '/admin/settings/channels'
	}
} as const;

/** A webhook and a notification channel share the queue and nothing a person sets up. */
export type EndpointFamily = keyof typeof FAMILIES;

export function endpointSubject(kind: EndpointKind) {
	return FAMILIES[kind === 'webhook' ? 'webhook' : 'channel'].subject;
}

export function endpointAction(
	kind: EndpointKind,
	verb: 'created' | 'updated' | 'deleted' | 'disabled'
): string {
	return `${endpointSubject(kind)}.${verb}`;
}
