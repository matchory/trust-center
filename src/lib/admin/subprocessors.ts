/**
 * The enabled locales whose portal page lists a published subprocessor.
 *
 * `listPublicSubprocessors` skips one with no purpose or data categories in
 * the reader's locale nor in the default one (`pickTranslation`), and a
 * translation always has both (`subprocessors.set_translations` requires
 * them). So a translation in the default locale lists it everywhere, and
 * without one it is listed only where its own locale has one.
 */
export function subprocessorShownIn(
	translatedLocales: readonly string[],
	locales: readonly string[],
	defaultLocale: string
): string[] {
	return translatedLocales.includes(defaultLocale)
		? [...locales]
		: locales.filter((locale) => translatedLocales.includes(locale));
}

export type SubprocessorState = 'draft' | 'announced' | 'published' | 'hidden';

/**
 * The one status chip (spec "Lists"). Announced is published with a start
 * date still ahead: the portal lists it already, under its coming date, which
 * is the notice a data processing agreement asks for. Published but listed in
 * no language is not "published" to anyone.
 */
export function subprocessorState(
	row: { published: boolean; startedAt: Date | null },
	shownIn: readonly string[],
	now: Date = new Date()
): SubprocessorState {
	if (!row.published) return 'draft';
	if (shownIn.length === 0) return 'hidden';
	return row.startedAt && row.startedAt.getTime() > now.getTime() ? 'announced' : 'published';
}
