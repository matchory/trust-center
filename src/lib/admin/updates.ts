import { publishedState } from './publishing.ts';

export const UPDATE_SEGMENTS = ['all', 'published', 'scheduled', 'draft'] as const;
export type UpdateSegment = (typeof UPDATE_SEGMENTS)[number];

export function updateState(
	publishedAt: Date | null,
	now: Date,
	shownIn: readonly string[]
): 'scheduled' | ReturnType<typeof publishedState> {
	if (publishedAt === null) return 'draft';
	if (publishedAt > now) return 'scheduled';
	return publishedState(true, shownIn);
}

/** `datetime-local` carries no zone, so both directions use UTC, as the field's label says. */
export function utcInputValue(date: Date | null): string {
	return date ? date.toISOString().slice(0, 16) : '';
}

const INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

export function fromUtcInput(raw: string): string | null {
	const value = raw.trim();
	if (!value) return null;
	const parts = INPUT.exec(value);
	if (!parts) return value;
	const [year, month, day, hour, minute, second] = parts.slice(1).map((part) => Number(part ?? 0));
	const date = new Date(Date.UTC(year!, month! - 1, day!, hour!, minute!, second!));
	// `Date.UTC` rolls 2026-02-30 over into March rather than refusing it.
	return date.toISOString().slice(0, 16) === value.slice(0, 16) ? date.toISOString() : value;
}
