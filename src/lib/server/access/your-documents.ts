import { and, asc, eq, inArray } from 'drizzle-orm';
import { pickInAnyLanguage } from '../../i18n/locale';
import { groupByKey } from '../collections';
import { documentUpdatedAt } from '../content/documents';
import { document, documentFile, documentTranslation } from '../db/schema';
import { getConfig } from '../config';
import type { Db } from '../db';
import type { ResolvedAccess } from './resolve';

export interface HeldBackDocument {
	documentId: string;
	slug: string;
	title: string;
	summary: string | null;
	/** Set when the texts are not in the reader's language. */
	titleFallbackLocale: string | null;
	/** Set when the file is not in the reader's language. */
	fileFallbackLocale: string | null;
	updatedAt: Date;
}

export interface GrantedDocument extends HeldBackDocument {
	fileId: string | null;
	sizeBytes: number | null;
}

async function listedDocuments(
	db: Db,
	ids: readonly string[],
	locale: string
): Promise<GrantedDocument[]> {
	const { defaultLocale } = getConfig();
	const [rows, translations, files] = await Promise.all([
		db
			.select({ documentId: document.id, slug: document.slug, updatedAt: documentUpdatedAt })
			.from(document)
			.where(inArray(document.id, [...ids]))
			.orderBy(asc(document.position), asc(document.slug)),
		db
			.select()
			.from(documentTranslation)
			.where(inArray(documentTranslation.documentId, [...ids]))
			.orderBy(asc(documentTranslation.locale)),
		db
			.select({
				documentId: documentFile.documentId,
				id: documentFile.id,
				locale: documentFile.locale,
				sizeBytes: documentFile.sizeBytes
			})
			.from(documentFile)
			.where(and(inArray(documentFile.documentId, [...ids]), eq(documentFile.isCurrent, true)))
			.orderBy(asc(documentFile.locale))
	]);
	const textsByDocument = groupByKey(translations, (row) => row.documentId);
	const filesByDocument = groupByKey(files, (row) => row.documentId);

	return rows.map((row) => {
		const text = pickInAnyLanguage(
			textsByDocument.get(row.documentId) ?? [],
			locale,
			defaultLocale
		);
		const file = pickInAnyLanguage(
			filesByDocument.get(row.documentId) ?? [],
			locale,
			defaultLocale
		);
		return {
			...row,
			title: text?.value.title ?? row.slug,
			summary: text?.value.summary ?? null,
			titleFallbackLocale: text?.isFallback ? text.locale : null,
			fileId: file?.value.id ?? null,
			sizeBytes: file?.value.sizeBytes ?? null,
			fileFallbackLocale: file?.isFallback ? file.locale : null
		};
	});
}

export async function grantedDocumentList(
	db: Db,
	access: ResolvedAccess,
	options: { locale: string }
): Promise<{ documents: GrantedDocument[]; expiresAt: Date | null; endsTogether: boolean }> {
	const granted = access.documents.open;
	if (granted.length === 0) return { documents: [], expiresAt: null, endsTogether: true };

	const ids = granted.map((row) => row.documentId);
	const documents = await listedDocuments(db, ids, options.locale);

	const soonest = new Date(Math.min(...granted.map((row) => row.expiresAt.getTime())));
	// By UTC day, as the page prints it: grants approved minutes apart end together.
	const day = (date: Date) => date.toISOString().slice(0, 10);

	return {
		expiresAt: soonest,
		endsTogether: granted.every((row) => day(row.expiresAt) === day(soonest)),
		documents
	};
}

export function readyFileIds(documents: readonly GrantedDocument[]): string[] {
	return documents.flatMap((row) => (row.fileId ? [row.fileId] : []));
}

/** Field by field: the file's id stays out of what a page is given before the document is open. */
const heldBack = (row: GrantedDocument): HeldBackDocument => ({
	documentId: row.documentId,
	slug: row.slug,
	title: row.title,
	summary: row.summary,
	titleFallbackLocale: row.titleFallbackLocale,
	fileFallbackLocale: row.fileFallbackLocale,
	updatedAt: row.updatedAt
});

export async function heldBackDocumentList(
	db: Db,
	access: ResolvedAccess,
	options: { locale: string }
): Promise<{ waiting: HeldBackDocument[]; unavailable: HeldBackDocument[] }> {
	const held = access.documents;
	const ids = [...held.waiting, ...held.unavailable];
	if (ids.length === 0) return { waiting: [], unavailable: [] };

	const listed = (await listedDocuments(db, ids, options.locale)).map(heldBack);
	const waiting = new Set(held.waiting);
	return {
		waiting: listed.filter((row) => waiting.has(row.documentId)),
		unavailable: listed.filter((row) => !waiting.has(row.documentId))
	};
}
