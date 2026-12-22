/** 16px: iOS Safari zooms into any field with smaller text. */
export const PORTAL_INPUT_CLASS =
	'w-full rounded-[var(--ui-radius)] border border-line-strong bg-panel px-3 py-[9px] text-[16px] leading-6 font-normal text-ink placeholder:text-ink-muted aria-invalid:border-danger';

export const PILL_CLASS =
	'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-[3px] p-th';

export const PILL_TONE = {
	accent: 'bg-accent-surface text-accent',
	ok: 'bg-ok-surface text-ok',
	warn: 'bg-warn-surface text-warn',
	danger: 'bg-danger-surface text-danger',
	neutral: 'bg-panel-muted text-ink-muted'
} as const;

export type PillTone = keyof typeof PILL_TONE;

export const TIMELINE_LIST = 'ml-[5px] border-l-2 border-accent/30';
export const TIMELINE_ITEM =
	'relative pl-5 before:absolute before:top-[7px] before:-left-[7px] before:size-3 before:rounded-full before:border-2 before:border-canvas before:bg-accent';

export const PAGE_HEADER = 'pt-4 pb-8';
export const PAGE_LEAD = 'mt-3 max-w-[62ch] p-lead text-ink-muted';

export const REGISTER_WIDE = 'max-[899px]:hidden';
