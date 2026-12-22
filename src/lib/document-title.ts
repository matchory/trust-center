export const TITLE_SEPARATOR = ' – ';

export function documentTitle(...parts: readonly (string | null | undefined)[]): string {
	return parts
		.map((part) => part?.trim())
		.filter((part): part is string => Boolean(part))
		.join(TITLE_SEPARATOR);
}
