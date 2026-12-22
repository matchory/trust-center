import type { DocumentTier, ShownControlStatus } from '#lib/content-types.ts';
import type { FileValidity } from '#lib/format.ts';
import { m } from '#lib/paraglide/messages.js';

/*
 * The words a visitor reads for the product's internal names (spec §5.5). One
 * module so a page never renders a database value, and so "tier" and
 * "implemented" have exactly one translation each. Every label is a function
 * called at render time: messages resolve per request, so a module-level
 * string would freeze whichever locale loaded the module first.
 */

/**
 * Two readings of one tier. A list row has room for a short label next to the
 * document; the request form is where a visitor decides, so it says who does
 * what ("Reviewed by our team") instead of naming a category.
 */
const TIER: Record<DocumentTier, Record<'list' | 'request', () => string>> = {
	public: { list: m.portal_word_tier_public, request: m.portal_word_tier_public },
	request: { list: m.portal_word_tier_request_list, request: m.portal_word_tier_request_request },
	nda: { list: m.portal_word_tier_nda_list, request: m.portal_word_tier_nda_request }
};

export function tierLabel(tier: DocumentTier, where: 'list' | 'request'): string {
	return TIER[tier][where]();
}

const CONTROL: Record<ShownControlStatus, () => string> = {
	implemented: m.portal_word_control_implemented,
	in_progress: m.portal_word_control_in_progress,
	planned: m.portal_word_control_planned
};

export function controlStatusLabel(status: ShownControlStatus): string {
	return CONTROL[status]();
}

/** The pill tone that goes with the word, so every page colours a status alike. */
export const CONTROL_STATUS_TONE = {
	implemented: 'ok',
	in_progress: 'warn',
	planned: 'neutral'
} as const satisfies Record<ShownControlStatus, string>;

/**
 * A dated file's validity as a pill: the tone and the word together, so the
 * home panel and the documents page cannot state one validity two ways.
 */
export const VALIDITY_PILL: Record<
	FileValidity,
	{ tone: 'ok' | 'warn' | 'danger' | 'neutral'; label: () => string }
> = {
	current: { tone: 'ok', label: m.documents_status_current },
	expiring: { tone: 'warn', label: m.documents_status_expiring },
	expired: { tone: 'danger', label: m.documents_status_expired },
	'not-yet-valid': { tone: 'neutral', label: m.documents_status_not_yet_valid }
};

// One source for update-kind labels: the portal pages already read them from there.
export {
	offeredTopics,
	updateKindDescription,
	updateKindLabel,
	updateKindTopic
} from './update-kinds';
