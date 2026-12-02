import type { ControlStatus, DocumentTier, UpdateKind } from '$lib/content-types';
import { m } from '$lib/paraglide/messages.js';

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

const CONTROL: Record<Exclude<ControlStatus, 'not_applicable'>, () => string> = {
	implemented: m.portal_word_control_implemented,
	in_progress: m.portal_word_control_in_progress,
	planned: m.portal_word_control_planned
};

export function controlStatusLabel(status: Exclude<ControlStatus, 'not_applicable'>): string {
	return CONTROL[status]();
}

/**
 * A control that does not apply is neither shown nor counted in "{n} of {m} in
 * place": listing it would invite the question of why it is missing, and
 * counting it would make the ratio unreachable (spec §5.5).
 */
export function isShownControl(
	status: ControlStatus
): status is Exclude<ControlStatus, 'not_applicable'> {
	return status !== 'not_applicable';
}

const UPDATE: Record<UpdateKind, () => string> = {
	document: m.portal_word_update_document,
	subprocessor: m.portal_word_update_subprocessor,
	certification: m.portal_word_update_certification,
	advisory: m.portal_word_update_advisory
};

export function updateKindLabel(kind: UpdateKind): string {
	return UPDATE[kind]();
}
