/**
 * What a person reads an item by: its name in their locale, else in the
 * default locale, else in any, else its slug. The console names things, it
 * does not slug them (12 Dec 2026); the slug is only the item's web address,
 * and the last resort for an item that has no name in any locale yet.
 *
 * Here rather than in `#lib/server/**` because components render it too.
 */
export function nameIn<T extends { locale: string }>(
	translations: readonly T[],
	field: keyof T,
	locale: string,
	defaultLocale: string,
	slug: string
): string {
	const pick = (wanted: string) =>
		translations.find((entry) => entry.locale === wanted)?.[field] as string | undefined;
	return (
		pick(locale) || pick(defaultLocale) || (translations[0]?.[field] as string | undefined) || slug
	);
}
