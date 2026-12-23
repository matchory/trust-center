import { readableIn } from '#lib/i18n/locale.ts';

/** The locales in which `listPublicControlGroups` finds both a title and a name for the group. */
export function controlReadableIn(
	titleLocales: readonly string[],
	groupNameLocales: readonly string[],
	locales: readonly string[],
	defaultLocale: string
): string[] {
	const named = readableIn(groupNameLocales, locales, defaultLocale);
	return readableIn(titleLocales, locales, defaultLocale).filter((locale) =>
		named.includes(locale)
	);
}
