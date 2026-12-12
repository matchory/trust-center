/**
 * What a person reads an item by: its name in their locale, else in the
 * default locale, else in any, else null — the caller supplies the slug as the
 * last resort. The console names things, it does not slug them (12 Dec 2026);
 * the slug is only the item's web address.
 *
 * One rule for the console, the operations' sentences and the activity log,
 * because copies of it drifted (lists skipped "any locale", breadcrumbs took
 * it, so one item had two names). Here rather than in `#lib/server/**` because
 * components call it too.
 */
export function nameOf(
	names: Readonly<Record<string, string>>,
	locale: string,
	defaultLocale: string
): string | null {
	return names[locale] || names[defaultLocale] || Object.values(names).find(Boolean) || null;
}

/** `{ locale: field }` from an editor's translation rows, for `nameOf`. */
export function namesFrom<T extends { locale: string }>(
	translations: readonly T[],
	field: keyof T
): Record<string, string> {
	return Object.fromEntries(
		translations.map((entry) => [entry.locale, String(entry[field] ?? '')])
	);
}
