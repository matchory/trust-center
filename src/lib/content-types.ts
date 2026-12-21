export const DOCUMENT_TIERS = ['public', 'request', 'nda'] as const;
export const DOCUMENT_STATUSES = ['draft', 'published', 'archived'] as const;
export type DocumentTier = (typeof DOCUMENT_TIERS)[number];
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];
/**
 * The tiers a requester reaches through a grant: what the gated routes serve,
 * and what makes "Your documents" worth a link in the portal's header. Both
 * named, rather than "everything that is not public": adding a tier here is a
 * decision about what a requester session may reach, not a refactor. Here, in
 * the neutral module, so content and delivery share one list without one
 * importing the other.
 */
export const GATED_TIERS = ['request', 'nda'] as const satisfies readonly DocumentTier[];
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
export const isShownControlStatus = (status: string): status is ShownControlStatus =>
	(SHOWN_CONTROL_STATUSES as readonly string[]).includes(status);
/**
 * An answer's tiers are the documents' tiers, so "who may read this" means one
 * thing across the portal. There is no `internal` tier: an answer nobody has
 * published is staff-only whatever its tier says.
 */
export const ANSWER_TIERS = DOCUMENT_TIERS;
export type AnswerTier = DocumentTier;
export const isAnswerTier = (value: string): value is AnswerTier =>
	(ANSWER_TIERS as readonly string[]).includes(value);
export const ANSWER_OUTCOMES = ['accepted', 'edited', 'rejected_match', 'rejected_answer'] as const;
export const FRAMEWORKS = ['caiq-v4', 'hecvat'] as const;
export type Framework = (typeof FRAMEWORKS)[number];
/** Each framework's own name, a proper name and so the same in every locale. */
export const FRAMEWORK_NAMES: Record<Framework, string> = {
	'caiq-v4': 'CAIQ v4',
	hecvat: 'HECVAT'
};
export const ANSWER_REFERENCE_KINDS = ['control', 'document', 'certification'] as const;
export type AnswerReferenceKind = (typeof ANSWER_REFERENCE_KINDS)[number];
export const DEFAULT_REVIEW_INTERVAL_DAYS = 365;
export const UPDATE_KINDS = ['document', 'subprocessor', 'certification', 'advisory'] as const;
export type UpdateKind = (typeof UPDATE_KINDS)[number];
/** What an update says about a subprocessor it names: that it was taken on, or let go. */
export const ANNOUNCED_CHANGES = ['added', 'removed'] as const;
export type AnnouncedChange = (typeof ANNOUNCED_CHANGES)[number];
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
 * A subprocessor's logo: raster images only, the types a website's own icon
 * is in. No SVG, unlike a branding logo: these come from third parties' sites,
 * and markup from a stranger is not worth keeping when nearly every icon is a
 * PNG or an ICO anyway. The type stored is always the one read from the bytes.
 */
export const VENDOR_LOGO_CONTENT_TYPES = [
	'image/png',
	'image/webp',
	'image/x-icon',
	'image/jpeg'
] as const;
export type VendorLogoContentType = (typeof VENDOR_LOGO_CONTENT_TYPES)[number];
/** A vendor logo is shown at most a few dozen pixels wide, so a small file is all it needs. */
export const VENDOR_LOGO_MAX_BYTES = 512 * 1024;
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
