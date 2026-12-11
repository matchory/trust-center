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
 * status added later is hidden until someone decides to show it; the SQL
 * predicate (`shownControl`) reads it, and the public list filters on that.
 */
export const SHOWN_CONTROL_STATUSES = ['implemented', 'in_progress', 'planned'] as const;
export type ShownControlStatus = (typeof SHOWN_CONTROL_STATUSES)[number];
export const ANSWER_VISIBILITIES = ['public', 'internal'] as const;
export type AnswerVisibility = (typeof ANSWER_VISIBILITIES)[number];
export const UPDATE_KINDS = ['document', 'subprocessor', 'certification', 'advisory'] as const;
export type UpdateKind = (typeof UPDATE_KINDS)[number];
export const POSTURE_STATUSES = ['none', 'current', 'on_request'] as const;
export type PostureStatus = (typeof POSTURE_STATUSES)[number];
export const POSTURE_LINK_KINDS = ['none', 'document', 'section', 'url'] as const;
export type PostureLinkKind = (typeof POSTURE_LINK_KINDS)[number];
/**
 * The operator theme's closed lists: the weights a typeface may be uploaded in
 * and the types a logo may be. One list each, because the stored schema, the
 * upload, the serving route and the settings form all enumerate them, and a
 * weight one of them missed is accepted in one place and a 404 in another.
 */
export const FONT_WEIGHTS = ['300', '400', '500', '600', '700'] as const;
export const LOGO_CONTENT_TYPES = ['image/png', 'image/svg+xml', 'image/webp'] as const;
/**
 * The home page's own title and lead, when the operator writes them. The title
 * gets the organisation name's limit, since it is set in the same large type in
 * the same narrow measure; the lead is a short paragraph, also the page's
 * search description. Shared because the schema and the form's `maxlength`
 * must agree.
 */
export const HOME_TITLE_MAX = 120;
export const HOME_LEAD_MAX = 400;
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

/**
 * What an operator who never named their organisation has stored. Shared so
 * the portal can tell "no name set" from a name, and word its title and its
 * header around it: comparing with the localised site title instead would show
 * the default name twice in any locale that translates that title.
 */
export const DEFAULT_ORGANIZATION_NAME = 'Trust Center';
