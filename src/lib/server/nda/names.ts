import { inArray } from 'drizzle-orm';
import { m } from '../../paraglide/messages.js';
import { assertIsLocale } from '../../paraglide/runtime.js';
import { ndaTemplateTranslation } from '../db/schema';
import type { Db } from '../db';

/**
 * What a requester reads an agreement as, by template: the name in their
 * language, else the name in any other, else the generic word. Never the slug
 * or the id: both are the operator's internals, and the title is printed on the
 * page, in the record and in the mail that carries it.
 */
export async function agreementTitles(
	db: Db,
	templateIds: readonly string[],
	locale: string
): Promise<Map<string, string>> {
	const rows =
		templateIds.length === 0
			? []
			: await db
					.select({
						templateId: ndaTemplateTranslation.templateId,
						locale: ndaTemplateTranslation.locale,
						name: ndaTemplateTranslation.name
					})
					.from(ndaTemplateTranslation)
					.where(inArray(ndaTemplateTranslation.templateId, [...templateIds]))
					// By locale, so "any other" is the same one on every read.
					.orderBy(ndaTemplateTranslation.locale);

	return new Map(
		templateIds.map((id) => {
			const own = rows.filter((row) => row.templateId === id && row.name.trim());
			const name = (own.find((row) => row.locale === locale) ?? own[0])?.name;
			return [id, name ?? untitledAgreement(locale)];
		})
	);
}

/** The generic word for an agreement with no name in any language. */
export function untitledAgreement(locale: string): string {
	return m.portal_agreement_untitled({}, { locale: assertIsLocale(locale) });
}

/** The longest file name written, in characters: inside every file system's limit. */
const MAX_NAME = 180;

/**
 * The acceptance record's file name, in the reader's language: the agreement's
 * title, its version and what the file is. The title is operator text, so
 * what a file system refuses or reads as a path goes: path separators become
 * hyphens, control and format characters and the characters Windows reserves
 * (`: ? * " < > |`) are dropped, and leading or trailing dots and spaces go.
 */
export function recordFilename(title: string, version: number, locale: string): string {
	const word = m.portal_agreement_record_file({}, { locale: assertIsLocale(locale) });
	const safeTitle = title
		.normalize('NFC')
		.replace(/[/\\]/g, '-')
		.replace(/[\p{Cc}\p{Cf}:?*"<>|]/gu, '')
		.replace(/^[.\s]+|[.\s]+$/g, '')
		.slice(0, MAX_NAME);
	return `${safeTitle || untitledAgreement(locale)} v${version} (${word}).pdf`;
}

/**
 * `Content-Disposition` for a file sent as a download: `filename*` per RFC 8187,
 * whose attr-char excludes `'()*` that `encodeURIComponent` leaves alone, and a
 * plain `filename=` for a client that reads only that, reduced to printable
 * ASCII (accents dropped, anything else `_`, no quote or backslash).
 */
export function attachmentDisposition(filename: string): string {
	const encoded = encodeURIComponent(filename).replace(
		/['()*]/g,
		(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
	);
	const ascii = filename
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^\x20-\x7e]|["\\]/g, '_');
	return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
