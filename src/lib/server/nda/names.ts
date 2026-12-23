import { inArray } from 'drizzle-orm';
import { m } from '../../paraglide/messages.js';
import { assertIsLocale } from '../../paraglide/runtime.js';
import { ndaTemplateTranslation } from '../db/schema';
import type { Db } from '../db';

/** Never falls back to the slug or the id: both are the operator's internals. */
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
					.orderBy(ndaTemplateTranslation.locale);

	return new Map(
		templateIds.map((id) => {
			const own = rows.filter((row) => row.templateId === id && row.name.trim());
			const name = (own.find((row) => row.locale === locale) ?? own[0])?.name;
			return [id, name ?? untitledAgreement(locale)];
		})
	);
}

export function untitledAgreement(locale: string): string {
	return m.portal_agreement_untitled({}, { locale: assertIsLocale(locale) });
}

/** Leaves room for the version and the word within the 255 bytes a file system allows. */
const MAX_TITLE_BYTES = 180;

function clipped(title: string): string {
	let bytes = 0;
	let end = 0;
	for (const character of title) {
		bytes += Buffer.byteLength(character);
		if (bytes > MAX_TITLE_BYTES) break;
		end += character.length;
	}
	return title.slice(0, end);
}

/** The title is operator text: what a file system refuses or reads as a path is removed. */
export function recordFilename(title: string, version: number, locale: string): string {
	const word = m.portal_agreement_record_file({}, { locale: assertIsLocale(locale) });
	const safeTitle = clipped(
		title
			.normalize('NFC')
			.replace(/[/\\]/g, '-')
			.replace(/[\p{Cc}\p{Cf}:?*"<>|]/gu, '')
			.replace(/^[.\s]+/, '')
	).replace(/[.\s]+$/, '');
	return `${safeTitle || untitledAgreement(locale)} v${version} (${word}).pdf`;
}

/** RFC 8187's attr-char excludes `'()*`, which `encodeURIComponent` leaves alone. */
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
