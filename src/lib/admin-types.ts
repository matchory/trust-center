import { m } from '#lib/paraglide/messages.js';
import { grantHasEnded, type GrantDisplayState } from './nda-types';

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

export function matchesGrantSegment(
	row: { displayState: GrantDisplayState; expiresAt: Date | null },
	segment: GrantSegment,
	now: Date = new Date()
): boolean {
	if (segment === 'all') return true;

	const live = !grantHasEnded(row.displayState);
	if (segment === 'ended') return !live;
	if (segment === 'active') return live;

	return (
		live &&
		row.expiresAt !== null &&
		row.expiresAt.getTime() - now.getTime() <= EXPIRING_WINDOW_DAYS * 86_400_000
	);
}

export const CONTENT_SEGMENTS = ['all', 'published', 'draft'] as const;
export type ContentSegment = (typeof CONTENT_SEGMENTS)[number];

export const CONTENT_SEGMENT_LABEL: Record<ContentSegment, () => string> = {
	all: () => m.admin_filter_all(),
	published: () => m.admin_content_state_published(),
	draft: () => m.admin_content_state_draft()
};

export const matchesContentSegment = (row: { published: boolean }, segment: ContentSegment) =>
	segment === 'all' || row.published === (segment === 'published');

/** `path` is localized; the first segment is the one shown without a parameter. */
export const segmentLinks = <Segment extends string>(
	labels: Readonly<Record<Segment, () => string>>,
	path: string
) =>
	(Object.entries(labels) as [Segment, () => string][]).map(([value, label], index) => ({
		value,
		label: label(),
		href: index === 0 ? path : `${path}?segment=${value}`
	}));

export function parseContentSegment(value: string | null): ContentSegment {
	return CONTENT_SEGMENTS.find((segment) => segment === value) ?? 'all';
}

export const DOCUMENT_SEGMENTS = ['all', 'published', 'draft', 'archived'] as const;
export type DocumentSegment = (typeof DOCUMENT_SEGMENTS)[number];

export const DOCUMENT_SEGMENT_LABEL: Record<DocumentSegment, () => string> = {
	...CONTENT_SEGMENT_LABEL,
	archived: () => m.admin_document_status_archived()
};

export function parseDocumentSegment(value: string | null): DocumentSegment {
	return DOCUMENT_SEGMENTS.find((segment) => segment === value) ?? 'all';
}
