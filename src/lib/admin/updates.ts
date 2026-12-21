/** The list's status filter: the chip's states, a live post no language lists counted as published. */
export const UPDATE_SEGMENTS = ['all', 'published', 'scheduled', 'draft'] as const;
export type UpdateSegment = (typeof UPDATE_SEGMENTS)[number];

/**
 * The enabled locales whose updates page lists a live post: `listPublicUpdates`
 * keeps a post with a translation in the reader's locale or the default one, so
 * one in the default locale lists it everywhere, and without one it is listed
 * only where its own locale has a translation.
 */
export function updateShownIn(
	translationLocales: readonly string[],
	locales: readonly string[],
	defaultLocale: string
): string[] {
	return translationLocales.includes(defaultLocale)
		? [...locales]
		: locales.filter((locale) => translationLocales.includes(locale));
}

/**
 * The one status chip. A post's date is both whether and when: none is a
 * draft, one still ahead is scheduled, one passed is live, and a live post no
 * language lists is published but shown to nobody.
 */
export function updateState(
	publishedAt: Date | null,
	now: Date,
	shownIn: readonly string[]
): 'draft' | 'scheduled' | 'published' | 'hidden' {
	if (publishedAt === null) return 'draft';
	if (publishedAt > now) return 'scheduled';
	return shownIn.length > 0 ? 'published' : 'hidden';
}

/**
 * A publication date as the editor's `datetime-local` input shows it: in UTC,
 * which the field's label says. The input carries no zone, so both directions
 * must agree on one; the browser's zone is unknown to the server that renders
 * the page, and the server's own zone is whatever the host was set to.
 */
export function utcInputValue(date: Date | null): string {
	return date ? date.toISOString().slice(0, 16) : '';
}

const INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * The editor's date read back the way it was shown: as UTC. `new Date(raw)` of
 * a zoneless value reads it in the server's local time, which moved every saved
 * date by the server's offset on any host not set to UTC.
 *
 * Empty is a draft (null). A value that is no such date at all is handed on as
 * typed, for the operation to refuse on `publishedAt`.
 */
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
