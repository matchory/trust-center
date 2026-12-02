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
