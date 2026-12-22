import { m } from '#lib/paraglide/messages.js';
import { locales, type Locale } from '#lib/paraglide/runtime.js';

export type { Locale };

/** A message without inputs, as a map of field names or statuses holds it. */
export type Word = (inputs: Record<string, never>, options: { locale: Locale }) => string;

/** What an agent, the audit trail's reader and an older row get. */
const ENGLISH = 'en' satisfies Locale;

/**
 * A pending action's sentence, in English and in every other compiled locale.
 *
 * Rendered when the action is stored rather than when it is read: it describes
 * the row as it was then, which only the call that asked has at hand, and a
 * stored message key would name nothing once an upgrade renamed the message.
 * `quoted` writes a name in English quotation marks and lets none inside, so
 * each pair is exactly one name and can take the language's own.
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
