import { m } from '#lib/paraglide/messages.js';
import type { GrantState } from './nda-types';

export const REQUEST_SEGMENTS = ['pending', 'decided', 'all'] as const;
export type RequestSegment = (typeof REQUEST_SEGMENTS)[number];
export const DEFAULT_REQUEST_SEGMENT: RequestSegment = 'pending';

export const REQUEST_SEGMENT_LABEL: Record<RequestSegment, () => string> = {
	pending: () => m.admin_requests_pending(),
	decided: () => m.admin_requests_decided(),
	all: () => m.admin_requests_all()
};

export function parseRequestSegment(value: string | null): RequestSegment {
	return REQUEST_SEGMENTS.find((segment) => segment === value) ?? DEFAULT_REQUEST_SEGMENT;
}

export const GRANT_SEGMENTS = ['active', 'expiring', 'ended', 'all'] as const;
export type GrantSegment = (typeof GRANT_SEGMENTS)[number];
export const DEFAULT_GRANT_SEGMENT: GrantSegment = 'all';

export const EXPIRING_WINDOW_DAYS = 7;

export function parseGrantSegment(value: string | null): GrantSegment {
	return GRANT_SEGMENTS.find((segment) => segment === value) ?? DEFAULT_GRANT_SEGMENT;
}

export const LIVE_GRANT_STATES: readonly GrantState[] = ['active', 'pending_acceptance'];

export function matchesGrantSegment(
	row: { state: GrantState; expiresAt: Date | null },
	segment: GrantSegment,
	now: Date = new Date()
): boolean {
	if (segment === 'all') return true;

	const live = LIVE_GRANT_STATES.includes(row.state);
	if (segment === 'ended') return !live;
	if (segment === 'active') return live;

	return (
		live &&
		row.expiresAt !== null &&
		row.expiresAt.getTime() - now.getTime() <= EXPIRING_WINDOW_DAYS * 86_400_000
	);
}
