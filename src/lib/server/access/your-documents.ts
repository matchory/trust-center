import { and, asc, eq, inArray } from 'drizzle-orm';
import { pickInAnyLanguage } from '../../i18n/locale';
import { groupByKey } from '../collections';
import { documentUpdatedAt } from '../content/documents';
import { document, documentFile, documentTranslation } from '../db/schema';
import { getConfig } from '../config';
import { grantedDocuments, heldBackDocuments } from './grants';
import type { Db } from '../db';

export interface HeldBackDocument {
	documentId: string;
	slug: string;
	title: string;
	summary: string | null;
	/** Set when the texts are not in the reader's language. */
	titleFallbackLocale: string | null;
	updatedAt: Date;
}

export interface GrantedDocument extends HeldBackDocument {
	fileId: string | null;
	sizeBytes: number | null;
	/** Set when the file is not in the reader's language. */
	fileFallbackLocale: string | null;
}

async function listedDocuments(
	db: Db,
	ids: readonly string[],
	locale: string
): Promise<HeldBackDocument[]> {
	const [rows, translations] = await Promise.all([
		db
			.select({ documentId: document.id, slug: document.slug, updatedAt: documentUpdatedAt })
			.from(document)
			.where(inArray(document.id, [...ids]))
			.orderBy(asc(document.position), asc(document.slug)),
		db
			.select()
			.from(documentTranslation)
			.where(inArray(documentTranslation.documentId, [...ids]))
			.orderBy(asc(documentTranslation.locale))
	]);
	const byDocument = groupByKey(translations, (row) => row.documentId);

	return rows.map((row) => {
		const picked = pickInAnyLanguage(
			byDocument.get(row.documentId) ?? [],
			locale,
			getConfig().defaultLocale
		);
		return {
			...row,
			title: picked?.value.title ?? row.slug,
			summary: picked?.value.summary ?? null,
			titleFallbackLocale: picked?.isFallback ? picked.locale : null
		};
	});
}

export async function grantedDocumentList(
	db: Db,
	requesterId: string,
	options: { locale: string }
): Promise<{ documents: GrantedDocument[]; expiresAt: Date | null; endsTogether: boolean }> {
	const { locales, defaultLocale } = getConfig();
	const granted = await grantedDocuments(db, requesterId, { locales });
	if (granted.length === 0) return { documents: [], expiresAt: null, endsTogether: true };

	const ids = granted.map((row) => row.documentId);
	const [listed, files] = await Promise.all([
		listedDocuments(db, ids, options.locale),
		db
			.select({
				documentId: documentFile.documentId,
				id: documentFile.id,
				locale: documentFile.locale,
				sizeBytes: documentFile.sizeBytes
			})
			.from(documentFile)
			.where(and(inArray(documentFile.documentId, ids), eq(documentFile.isCurrent, true)))
			.orderBy(asc(documentFile.locale))
	]);
	const filesByDocument = groupByKey(files, (row) => row.documentId);

	const soonest = new Date(Math.min(...granted.map((row) => row.expiresAt.getTime())));
	// By UTC day, as the page prints it: grants approved minutes apart end together.
	const day = (date: Date) => date.toISOString().slice(0, 10);

	return {
		expiresAt: soonest,
		endsTogether: granted.every((row) => day(row.expiresAt) === day(soonest)),
		documents: listed.map((row) => {
			const file = pickInAnyLanguage(
				filesByDocument.get(row.documentId) ?? [],
				options.locale,
				defaultLocale
			);
			return {
				...row,
				fileId: file?.value.id ?? null,
				sizeBytes: file?.value.sizeBytes ?? null,
				fileFallbackLocale: file?.isFallback ? file.locale : null
			};
		})
	};
}

export function readyFileIds(documents: readonly GrantedDocument[]): string[] {
	return documents.flatMap((row) => (row.fileId ? [row.fileId] : []));
}

export async function heldBackDocumentList(
	db: Db,
	requesterId: string,
	options: { locale: string; granted: readonly GrantedDocument[] }
): Promise<{ waiting: HeldBackDocument[]; unavailable: HeldBackDocument[] }> {
	const held = await heldBackDocuments(db, requesterId, {
		locales: getConfig().locales
	});
	const downloadable = new Set(options.granted.map((row) => row.documentId));
	const ids = [...held.waiting, ...held.unavailable].filter((id) => !downloadable.has(id));
	if (ids.length === 0) return { waiting: [], unavailable: [] };

	const listed = await listedDocuments(db, ids, options.locale);
	const waiting = new Set(held.waiting);
	return {
		waiting: listed.filter((row) => waiting.has(row.documentId)),
		unavailable: listed.filter((row) => !waiting.has(row.documentId))
	};
}
