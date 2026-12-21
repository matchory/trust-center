/**
 * The enabled locales whose portal pages show a published certification.
 *
 * The home page skips a certification with no scope in the reader's locale
 * nor in the default one (`listPublicCertifications`, through
 * `pickTranslation`), although it never prints the scope. So a scope in the
 * default locale shows it everywhere, and without one it shows only where its
 * own locale has a scope.
 */
export function certificationShownIn(
	scopeLocales: readonly string[],
	locales: readonly string[],
	defaultLocale: string
): string[] {
	return scopeLocales.includes(defaultLocale)
		? [...locales]
		: locales.filter((locale) => scopeLocales.includes(locale));
}

/** The one status chip: published but shown in no language is not "published" to anyone. */
export function certificationState(
	published: boolean,
	shownIn: readonly string[]
): 'draft' | 'published' | 'hidden' {
	if (!published) return 'draft';
	return shownIn.length > 0 ? 'published' : 'hidden';
}
