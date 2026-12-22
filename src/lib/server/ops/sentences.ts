import { m } from '#lib/paraglide/messages.js';
import { locales, type Locale } from '#lib/paraglide/runtime.js';

export type { Locale };

export type Word = (inputs: Record<string, never>, options: { locale: Locale }) => string;

const ENGLISH = 'en' satisfies Locale;

/**
 * Rendered when stored, not when read: the row may change and an upgrade may rename a message.
 * `quoted` lets no quotation mark inside a name, so each pair is exactly one name.
 */
export function sentences(describe: (locale: Locale) => string): {
	description: string;
	descriptions: Record<string, string>;
} {
	return {
		description: describe(ENGLISH),
		descriptions: Object.fromEntries(
			locales
				.filter((locale) => locale !== ENGLISH)
				.map((locale) => [
					locale,
					describe(locale).replace(/\u201c([^\u201c\u201d]*)\u201d/g, (_, name: string) =>
						m.pending_quoted({ name }, { locale })
					)
				])
		)
	};
}
