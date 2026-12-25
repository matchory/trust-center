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

/** Without what a reader does not see. */
const seen = (name: string) =>
	name
		.normalize('NFKC')
		.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();

/** With the slug where another row reads the same. */
export function calledApart<T extends { id: string; slug: string }>(
	rows: readonly T[],
	row: T,
	called: (row: T) => string
): string {
	const name = called(row);
	const twin = rows.some((other) => other.id !== row.id && seen(called(other)) === seen(name));
	return twin ? `${name} [${row.slug}]` : name;
}

/** By id, for a list that somebody chooses from or judges by name. */
export const namesApart = (
	rows: readonly { id: string; slug: string; names: Readonly<Record<string, string>> }[],
	locale: string,
	defaultLocale: string
): Record<string, string> =>
	Object.fromEntries(
		rows.map((row) => [
			row.id,
			calledApart(rows, row, ({ names, slug }) => nameOf(names, locale, defaultLocale) ?? slug)
		])
	);
