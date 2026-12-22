export function nameOf(
	names: Readonly<Record<string, string>>,
	locale: string,
	defaultLocale: string
): string | null {
	return names[locale] || names[defaultLocale] || Object.values(names).find(Boolean) || null;
}

export function namesFrom<T extends { locale: string }>(
	translations: readonly T[],
	field: keyof T
): Record<string, string> {
	return Object.fromEntries(
		translations.map((entry) => [entry.locale, String(entry[field] ?? '')])
	);
}
