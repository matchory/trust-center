import type { DocumentTier, ShownControlStatus } from '#lib/content-types.ts';
import type { FileValidity } from '#lib/format.ts';
import { m } from '#lib/paraglide/messages.js';

// Functions: a module-level string would keep the locale that loaded the module first.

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

export const CONTROL_STATUS_TONE = {
	implemented: 'ok',
	in_progress: 'warn',
	planned: 'neutral'
} as const satisfies Record<ShownControlStatus, string>;

export const VALIDITY_PILL: Record<
	FileValidity,
	{ tone: 'ok' | 'warn' | 'danger' | 'neutral'; label: () => string }
> = {
	current: { tone: 'ok', label: m.documents_status_current },
	expiring: { tone: 'warn', label: m.documents_status_expiring },
	expired: { tone: 'danger', label: m.documents_status_expired },
	'not-yet-valid': { tone: 'neutral', label: m.documents_status_not_yet_valid }
};

export { updateKindDescription, updateKindLabel, updateKindTopic } from './update-kinds';
