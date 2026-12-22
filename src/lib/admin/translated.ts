import { endonym } from '#lib/i18n/locale.ts';

/** What the save bar calls each input `field.locale`. */
export function translatedLabels(
	locales: readonly string[],
	fields: Readonly<Record<string, string>>
): Record<string, string> {
	return Object.fromEntries(
		locales.flatMap((locale) =>
			Object.entries(fields).map(([field, label]) => [
				`${field}.${locale}`,
				`${label} (${endonym(locale)})`
			])
		)
	);
}

export function completeness<T extends object>(
	translation: T | null | undefined,
	fields: readonly (keyof T)[]
): { missing: number; total: number } {
	return {
		missing: fields.filter((field) => !translation?.[field]).length,
		total: fields.length
	};
}
