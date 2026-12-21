/**
 * The separator between the parts of a document title. An en dash with spaces
 * ("Documents – Nordwind"), the common practice for "page, then site", and the
 * one separator for both surfaces: a middle dot is used nowhere in a title
 * (the owner's ruling), and a vertical bar reads as a code-ish divider in a
 * tab strip.
 */
export const TITLE_SEPARATOR = ' – ';

/**
 * A `<title>` from its parts, most specific first. A part that is missing or
 * blank is left out rather than leaving a dangling separator, so a caller can
 * pass an optional record name or section as it is.
 */
export function documentTitle(...parts: readonly (string | null | undefined)[]): string {
	return parts
		.map((part) => part?.trim())
		.filter((part): part is string => Boolean(part))
		.join(TITLE_SEPARATOR);
}
