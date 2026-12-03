export const DOCUMENT_TIERS = ['public', 'request', 'nda'] as const;
export const DOCUMENT_STATUSES = ['draft', 'published', 'archived'] as const;
export type DocumentTier = (typeof DOCUMENT_TIERS)[number];
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];
export const CONTROL_STATUSES = [
	'implemented',
	'in_progress',
	'planned',
	'not_applicable'
] as const;
export type ControlStatus = (typeof CONTROL_STATUSES)[number];
/**
 * The statuses the portal shows. Listed rather than derived by exclusion, so a
 * status added later is hidden until someone decides to show it; the page's
 * filter (`isShownControl`) and the SQL predicates (`shownControl`) both read it.
 */
export const SHOWN_CONTROL_STATUSES = ['implemented', 'in_progress', 'planned'] as const;
export const ANSWER_VISIBILITIES = ['public', 'internal'] as const;
export type AnswerVisibility = (typeof ANSWER_VISIBILITIES)[number];
export const UPDATE_KINDS = ['document', 'subprocessor', 'certification', 'advisory'] as const;
export type UpdateKind = (typeof UPDATE_KINDS)[number];
export const POSTURE_STATUSES = ['none', 'current', 'on_request'] as const;
export type PostureStatus = (typeof POSTURE_STATUSES)[number];
export const POSTURE_LINK_KINDS = ['none', 'document', 'section', 'url'] as const;
export type PostureLinkKind = (typeof POSTURE_LINK_KINDS)[number];
/** What the "Where we stand today" panel has room for (spec §7.1). */
export const MAX_PUBLIC_POSTURE_STATEMENTS = 6;
export const PORTAL_SECTION_KEYS = [
	'documents',
	'controls',
	'subprocessors',
	'faq',
	'updates'
] as const;
export type PortalSectionKey = (typeof PORTAL_SECTION_KEYS)[number];
