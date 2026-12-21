import { m } from '#lib/paraglide/messages.js';
import type { GrantState } from './nda-types';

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

/**
 * A4's segments (spec §9.3).
 *
 * **Rewritten in phase 6 against A4, which is the figure §9.3 asked for and
 * never named.** A4 draws *Active 38 · Expiring soon 2 · Ended 104 · All 142*,
 * resting on Active — and its own arithmetic says these are not a partition:
 * 38 + 104 = 142, so **Expiring soon is a subset of Active**, not a fourth
 * slice beside it.
 *
 * What went, and why it is not a loss: the old *Blocked* segment. A4 has none,
 * and a blocked grant is already impossible to miss without one — it is live,
 * so it sits under Active; it carries a `blocked` badge; it gets its own
 * full-width sub-row saying what broke; and the Overview counts it in a tile of
 * its own. A filter for it was a fourth way to say the same thing.
 *
 * **What did not change: *All* still rests.** A4 highlights its *Active* pill,
 * and phase 6 took the vocabulary from the figure without taking the default —
 * because the figure contradicts itself on exactly that point. Under a
 * highlighted *Active 38* it lists a revoked row and a blocked one and labels
 * the set "6 of 142 shown", and 142 is its *All* count. The row list is a
 * sample, not a filtered view, so it is not evidence about what rests.
 *
 * Against that, phase 4's reason for *All* is explicit and still true: revoked
 * rows stay visible, *because a console's screens get printed into audit packs*.
 * Resting on *Active* would also make a just-revoked row vanish from the list
 * an operator revoked it on, which `admin-access.spec.ts` noticed immediately.
 */
export const GRANT_SEGMENTS = ['active', 'expiring', 'ended', 'all'] as const;
export type GrantSegment = (typeof GRANT_SEGMENTS)[number];
export const DEFAULT_GRANT_SEGMENT: GrantSegment = 'all';

/**
 * The window "expiring soon" means, shared with the Overview's tile of the same
 * name (`overview.ts` re-exports it).
 *
 * Here rather than there because this module is client-importable and that one
 * is not, and because §8.1's discipline about `expiringSoon` applies just as
 * well between two screens as between a tile and a job: two numbers called
 * "expiring" that disagree are worse than either alone.
 */
export const EXPIRING_WINDOW_DAYS = 7;

/** As `parseRequestSegment`: a hand-edited value is dropped, never 400'd. */
export function parseGrantSegment(value: string | null): GrantSegment {
	return GRANT_SEGMENTS.find((segment) => segment === value) ?? DEFAULT_GRANT_SEGMENT;
}

/**
 * The two states in which a grant can still confer access, or come to — §4's
 * "live", as `grantState` names it. Shared with the server's own reading in
 * `blocked.ts`, which expresses the same two branches as SQL.
 */
export const LIVE_GRANT_STATES: readonly GrantState[] = ['active', 'pending_acceptance'];

/**
 * Whether a row belongs in a segment. Here rather than in the load because the
 * pills' counts and the rows they filter to must agree, and one predicate is
 * how that is guaranteed.
 */
export function matchesGrantSegment(
	row: { state: GrantState; expiresAt: Date | null },
	segment: GrantSegment,
	now: Date = new Date()
): boolean {
	if (segment === 'all') return true;

	const live = LIVE_GRANT_STATES.includes(row.state);
	if (segment === 'ended') return !live;
	if (segment === 'active') return live;

	// Expiring: live, and ending inside the window. A grant still awaiting
	// acceptance is deliberately excluded rather than treated as imminent — its
	// `expires_at` is null because §9.2's term begins with the signature, so
	// there is no date for it to be near.
	return (
		live &&
		row.expiresAt !== null &&
		row.expiresAt.getTime() - now.getTime() <= EXPIRING_WINDOW_DAYS * 86_400_000
	);
}

/**
 * A content list's publication filter. Unlike the request and grant pills it
 * carries no counts and filters rows the page already has: the reorderable
 * lists load every row, because a section's order is only submitted whole.
 */
export const CONTENT_SEGMENTS = ['all', 'published', 'draft'] as const;
export type ContentSegment = (typeof CONTENT_SEGMENTS)[number];

export function parseContentSegment(value: string | null): ContentSegment {
	return CONTENT_SEGMENTS.find((segment) => segment === value) ?? 'all';
}

/** A document has a third state, taken down, which the list filters for too. */
export const DOCUMENT_SEGMENTS = ['all', 'published', 'draft', 'archived'] as const;
export type DocumentSegment = (typeof DOCUMENT_SEGMENTS)[number];

export function parseDocumentSegment(value: string | null): DocumentSegment {
	return DOCUMENT_SEGMENTS.find((segment) => segment === value) ?? 'all';
}
