import type { DocumentStatus } from '#lib/content-types.ts';

/**
 * Where text in `textLocales` can be read under `pickTranslation`: every
 * enabled locale when the default one has it, else only its own. The same
 * rule as `postureShownIn`, written here so the operations can use it without
 * the console's message catalog.
 */
function readableIn(
	textLocales: readonly string[],
	locales: readonly string[],
	defaultLocale: string
): string[] {
	return textLocales.includes(defaultLocale)
		? [...locales]
		: locales.filter((locale) => textLocales.includes(locale));
}

/**
 * The enabled locales whose documents page lists a published document.
 *
 * `listDocumentsByTier` skips a document with no title in the reader's
 * locale nor in the default one, and a whole category with no name in either
 * (both through `pickTranslation`). So a document is listed where both its
 * title and its category's name can be read, by the same rule a posture
 * statement's text follows (`readableIn`). The home page takes its pinned
 * documents from that list, so the same locales hold there.
 */
export function documentShownIn(
	titleLocales: readonly string[],
	categoryLocales: readonly string[],
	locales: readonly string[],
	defaultLocale: string
): string[] {
	const byCategory = readableIn(categoryLocales, locales, defaultLocale);
	return readableIn(titleLocales, locales, defaultLocale).filter((locale) =>
		byCategory.includes(locale)
	);
}

/**
 * The one status chip: a published document listed in no language is
 * published but not shown, and says so.
 */
export function documentState(
	status: DocumentStatus,
	shownIn: readonly string[]
): 'draft' | 'published' | 'hidden' | 'archived' {
	if (status === 'archived') return 'archived';
	if (status === 'draft') return 'draft';
	return shownIn.length > 0 ? 'published' : 'hidden';
}
