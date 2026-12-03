/*
 * Class strings the portal primitives share with the pages that compose them.
 * Strings rather than components where the element has to stay the caller's:
 * a field's control may be an <input> or a <textarea>, and a pill's tone is
 * read by two components with different vocabularies.
 */

/** The look of a portal text control (spec §5.1: 15px body, `--ui-radius` corners). */
export const PORTAL_INPUT_CLASS =
	'w-full rounded-[var(--ui-radius)] border border-line-strong bg-panel px-3 py-[11px] p-body font-normal text-ink placeholder:text-ink-muted aria-invalid:border-danger';

/**
 * One pill for access and status alike, on the portal's scale rather than the
 * console `Badge`'s: the two surfaces have different type steps. Its text is
 * the 12.5/500 step, which the scale names after its other use, `.p-th`.
 */
export const PILL_CLASS =
	'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-[3px] p-th';

/** Tone to token, as `Badge` maps it: a tinted surface under its own ink. */
export const PILL_TONE = {
	accent: 'bg-accent-surface text-accent',
	ok: 'bg-ok-surface text-ok',
	warn: 'bg-warn-surface text-warn',
	danger: 'bg-danger-surface text-danger',
	neutral: 'bg-panel-muted text-ink-muted'
} as const;

export type PillTone = keyof typeof PILL_TONE;

/**
 * A dated list drawn as a timeline: the rule down the left and a marker per
 * entry. Shared by the home page's recent changes and the updates page, so the
 * two cannot drift. Entries add their own bottom padding, which differs: the
 * home list is a teaser and the updates page carries whole bodies.
 */
export const TIMELINE_LIST = 'ml-[5px] border-l-2 border-accent/30';
export const TIMELINE_ITEM =
	'relative pl-5 before:absolute before:top-[7px] before:-left-[7px] before:size-3 before:rounded-full before:border-2 before:border-canvas before:bg-accent';

/** The top of a portal page: its title, and the lead paragraph under it at a readable measure. */
export const PAGE_HEADER = 'pt-4 pb-8';
export const PAGE_LEAD = 'mt-3 max-w-[62ch] p-lead text-ink-muted';

/**
 * Hidden below 900px, where a register keeps one or two columns and what the
 * others said moves under the row's title. One name for the breakpoint the
 * registers share; each page still says which columns it drops and why.
 */
export const REGISTER_WIDE = 'max-[899px]:hidden';
