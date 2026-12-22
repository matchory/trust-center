import { getConfig } from '../config';

export async function saveTranslationsFromForm<T>(
	form: FormData,
	read: (form: FormData, locale: string) => T | null,
	save: (locale: string, values: T) => Promise<void>
): Promise<void> {
	for (const locale of getConfig().locales) {
		const values = read(form, locale);
		if (values !== null) await save(locale, values);
	}
}
