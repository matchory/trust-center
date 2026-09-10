import { m } from '$lib/paraglide/messages.js';

/**
 * The Overview's embedded queue segments (spec §8.4), here rather than in
 * `server/admin` for the reason `analytics-types.ts` exists: the pills that
 * offer them and the load that validates them must be the same list, and **a
 * component may not import a server module**. They were briefly two lists — a
 * server tuple and three literals in the page — which is a mismatch nobody can
 * see, because an unrecognised value falls back silently.
 *
 * *Open* is `pending` plus `info_requested`; a decided request, including one
 * a rule decided, sits under Decided (spec §8.5.1).
 */
export const REQUEST_SEGMENTS = ['pending', 'decided', 'all'] as const;
export type RequestSegment = (typeof REQUEST_SEGMENTS)[number];
export const DEFAULT_REQUEST_SEGMENT: RequestSegment = 'pending';

/**
 * What each pill is called, beside the list it labels.
 *
 * Two pages render these — the queue and the Overview's embedded table — and
 * both held a byte-identical copy of this map, which is the shape the module
 * comment above says the segment list itself was extracted to prevent. A fourth
 * segment is now one edit, and the getters are called at render time so a German
 * console reads German (the same reason `updateKindLabel` exists for update
 * kinds).
 */
export const REQUEST_SEGMENT_LABEL: Record<RequestSegment, () => string> = {
	pending: () => m.admin_requests_pending(),
	decided: () => m.admin_requests_decided(),
	all: () => m.admin_requests_all()
};

/**
 * A hand-edited segment is dropped rather than 400'd — the same choice
 * `parseWindow` makes for the dashboard's window, and the audit page for its
 * date filters. The parameter is user-editable and a typo in a shared link
 * must not take down the console's front door.
 *
 * Named for its subject since phase 4: the grants list has segments of its own,
 * and two parsers over two vocabularies must not share one name.
 */
export function parseRequestSegment(value: string | null): RequestSegment {
	return REQUEST_SEGMENTS.find((segment) => segment === value) ?? DEFAULT_REQUEST_SEGMENT;
}
