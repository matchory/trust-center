import type { ChannelKind } from '../../db/schema';

export interface ChannelAddress {
	kind: ChannelKind;
	channelId: string;
}

const SLACK_ID = /^[CG][A-Z0-9]{8,}$/;
const TEAMS_ID = /^19:[A-Za-z0-9_-]+@thread\.(tacv2|skype)$/;
const TEAMS_HOSTS = new Set(['teams.microsoft.com', 'teams.cloud.microsoft']);

function byId(id: string): ChannelAddress | null {
	if (SLACK_ID.test(id)) return { kind: 'slack', channelId: id };
	if (TEAMS_ID.test(id)) return { kind: 'teams', channelId: id };
	return null;
}

/** Reads the link each client copies for a channel, or the bare id. */
export function parseChannelAddress(raw: string): ChannelAddress | null {
	const input = raw.trim();
	const direct = byId(input);
	if (direct) return direct;

	let url: URL;
	let segments: string[];
	try {
		url = new URL(input);
		segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
	} catch {
		return null;
	}
	if (url.protocol !== 'https:') return null;

	if (url.hostname.endsWith('.slack.com') && segments[0] === 'archives') {
		const found = byId(segments[1] ?? '');
		return found?.kind === 'slack' ? found : null;
	}
	if (TEAMS_HOSTS.has(url.hostname) && segments[0] === 'l' && segments[1] === 'channel') {
		const found = byId(segments[2] ?? '');
		return found?.kind === 'teams' ? found : null;
	}
	return null;
}
