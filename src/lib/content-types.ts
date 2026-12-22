export const DOCUMENT_TIERS = ['public', 'request', 'nda'] as const;
export const DOCUMENT_STATUSES = ['draft', 'published', 'archived'] as const;
export type DocumentTier = (typeof DOCUMENT_TIERS)[number];
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];
/** Named, not "everything but public": a new tier must not widen access by omission. */
export const GATED_TIERS = ['request', 'nda'] as const satisfies readonly DocumentTier[];
export const CONTROL_STATUSES = [
	'implemented',
	'in_progress',
	'planned',
	'not_applicable'
] as const;
export type ControlStatus = (typeof CONTROL_STATUSES)[number];
/** Listed rather than derived, so a status added later stays hidden. */
export const SHOWN_CONTROL_STATUSES = ['implemented', 'in_progress', 'planned'] as const;
export type ShownControlStatus = (typeof SHOWN_CONTROL_STATUSES)[number];
export const isShownControlStatus = (status: string): status is ShownControlStatus =>
	(SHOWN_CONTROL_STATUSES as readonly string[]).includes(status);
export const ANSWER_TIERS = DOCUMENT_TIERS;
export type AnswerTier = DocumentTier;
export const isAnswerTier = (value: string): value is AnswerTier =>
	(ANSWER_TIERS as readonly string[]).includes(value);
export const ANSWER_OUTCOMES = ['accepted', 'edited', 'rejected_match', 'rejected_answer'] as const;
export const FRAMEWORKS = ['caiq-v4', 'hecvat'] as const;
export type Framework = (typeof FRAMEWORKS)[number];
export const FRAMEWORK_NAMES: Record<Framework, string> = {
	'caiq-v4': 'CAIQ v4',
	hecvat: 'HECVAT'
};
export const ANSWER_REFERENCE_KINDS = ['control', 'document', 'certification'] as const;
export type AnswerReferenceKind = (typeof ANSWER_REFERENCE_KINDS)[number];
export const DEFAULT_REVIEW_INTERVAL_DAYS = 365;
export const UPDATE_KINDS = ['document', 'subprocessor', 'certification', 'advisory'] as const;
export type UpdateKind = (typeof UPDATE_KINDS)[number];
export const ANNOUNCED_CHANGES = ['added', 'removed'] as const;
export type AnnouncedChange = (typeof ANNOUNCED_CHANGES)[number];
export const POSTURE_STATUSES = ['none', 'current', 'on_request'] as const;
export type PostureStatus = (typeof POSTURE_STATUSES)[number];
export const POSTURE_LINK_KINDS = ['none', 'document', 'section', 'url'] as const;
export type PostureLinkKind = (typeof POSTURE_LINK_KINDS)[number];
export const FONT_WEIGHTS = ['300', '400', '500', '600', '700'] as const;
export const LOGO_CONTENT_TYPES = ['image/png', 'image/svg+xml', 'image/webp'] as const;
/** No SVG: these files come from third parties' sites. */
export const VENDOR_LOGO_CONTENT_TYPES = [
	'image/png',
	'image/webp',
	'image/x-icon',
	'image/jpeg'
] as const;
export type VendorLogoContentType = (typeof VENDOR_LOGO_CONTENT_TYPES)[number];
export const VENDOR_LOGO_MAX_BYTES = 512 * 1024;
export const HOME_TITLE_MAX = 120;
export const HOME_LEAD_MAX = 400;
export const MAX_PUBLIC_POSTURE_STATEMENTS = 6;
export const PORTAL_SECTION_KEYS = [
	'documents',
	'controls',
	'subprocessors',
	'faq',
	'updates'
] as const;
export type PortalSectionKey = (typeof PORTAL_SECTION_KEYS)[number];

export const DEFAULT_ORGANIZATION_NAME = 'Trust Center';
