import type { ChannelInput } from '#lib/server/egress/endpoints.ts';

export function channelInput(form: FormData): ChannelInput {
	return {
		name: String(form.get('name') ?? ''),
		channel: String(form.get('channel') ?? ''),
		topics: form.getAll('topics').map(String),
		decisions: form.get('decisions') === 'on'
	};
}
