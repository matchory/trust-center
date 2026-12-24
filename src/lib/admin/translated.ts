import { endonym } from '#lib/i18n/locale.ts';
import { m } from '#lib/paraglide/messages.js';

export const removeFormId = (formId: string) => `${formId}-remove-translation`;

export interface TranslationRemoval {
	/** The form the button posts, outside the editor's own. */
	form: string;
	sentence: (language: string) => string;
	/** A locale whose text cannot be removed. */
	keep?: string;
	/** Where the tab's completeness is not what is stored. */
	stored?: (locale: string) => boolean;
}

export const removalOf = (formId: string, name: string, keep?: string): TranslationRemoval => ({
	form: removeFormId(formId),
	sentence: (language) => m.admin_translation_remove_confirm({ language, name }),
	keep
});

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
