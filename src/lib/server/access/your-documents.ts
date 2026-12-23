import { and, eq, inArray } from 'drizzle-orm';
import { documentUpdatedAt } from '../content/documents';
import { document, documentFile, documentTranslation } from '../db/schema';
import { getConfig } from '../config';
import { grantedDocuments, heldBackDocuments } from './grants';
import type { Db } from '../db';

export interface GrantedDocument {
	documentId: string;
	slug: string;
	title: string;
	summary: string | null;
	fileId: string | null;
	filename: string | null;
	sizeBytes: number | null;
	version: number | null;
	validUntil: Date | null;
	updatedAt: Date;
}

export async function grantedDocumentList(
	db: Db,
	requesterId: string,
	options: { locale: string }
): Promise<{ documents: GrantedDocument[]; expiresAt: Date | null; endsTogether: boolean }> {
	const granted = await grantedDocuments(db, requesterId, { locales: getConfig().locales });
	if (granted.length === 0) return { documents: [], expiresAt: null, endsTogether: true };

	const rows = await db
		.select({
			documentId: document.id,
			slug: document.slug,
			title: documentTranslation.title,
			summary: documentTranslation.summary,
			fileId: documentFile.id,
			filename: documentFile.filename,
			sizeBytes: documentFile.sizeBytes,
			version: documentFile.version,
			validUntil: documentFile.validUntil,
			updatedAt: documentUpdatedAt
		})
		.from(document)
		.leftJoin(
			documentTranslation,
			and(
				eq(documentTranslation.documentId, document.id),
				eq(documentTranslation.locale, options.locale)
			)
		)
		.leftJoin(
			documentFile,
			and(
				eq(documentFile.documentId, document.id),
				eq(documentFile.locale, options.locale),
				eq(documentFile.isCurrent, true)
			)
		)
		.where(
			inArray(
				document.id,
				granted.map((row) => row.documentId)
			)
		)
		.orderBy(document.position);

	const soonest = new Date(Math.min(...granted.map((row) => row.expiresAt.getTime())));
	// By UTC day, as the page prints it: grants approved minutes apart end together.
	const day = (date: Date) => date.toISOString().slice(0, 10);

	return {
		expiresAt: soonest,
		endsTogether: granted.every((row) => day(row.expiresAt) === day(soonest)),
		documents: rows.map((row) => ({ ...row, title: row.title ?? row.slug }))
	};
}

export function readyFileIds(documents: readonly GrantedDocument[]): string[] {
	return documents.flatMap((row) => (row.fileId ? [row.fileId] : []));
}

export interface HeldBackDocument {
	documentId: string;
	slug: string;
	title: string;
	summary: string | null;
	updatedAt: Date;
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

	const rows = await db
		.select({
			documentId: document.id,
			slug: document.slug,
			title: documentTranslation.title,
			summary: documentTranslation.summary,
			updatedAt: documentUpdatedAt
		})
		.from(document)
		.leftJoin(
			documentTranslation,
			and(
				eq(documentTranslation.documentId, document.id),
				eq(documentTranslation.locale, options.locale)
			)
		)
		.where(inArray(document.id, ids))
		.orderBy(document.position);

	const listed = rows.map((row) => ({ ...row, title: row.title ?? row.slug }));
	const waiting = new Set(held.waiting);
	return {
		waiting: listed.filter((row) => waiting.has(row.documentId)),
		unavailable: listed.filter((row) => !waiting.has(row.documentId))
	};
}
