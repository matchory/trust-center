import { inArray } from 'drizzle-orm';
import { m } from '../../paraglide/messages.js';
import { assertIsLocale } from '../../paraglide/runtime.js';
import { entryNames } from '../delivery/bundle';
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

/**
 * The acceptance record's file name, in the reader's language: the agreement's
 * title, its version and what the file is. Through the archive's own entry
 * sanitiser, because the title is operator text and a slash or a control
 * character in it must not reach a file system.
 */
export function recordFilename(title: string, version: number, locale: string): string {
	const word = m.portal_agreement_record_file({}, { locale: assertIsLocale(locale) });
	// A slash would otherwise cut the title down to what follows it.
	const safeTitle = title.replace(/[/\\]/g, '-');
	return entryNames([`${safeTitle} v${version} (${word}).pdf`])[0]!;
}
