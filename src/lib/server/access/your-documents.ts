import { and, eq, inArray, sql } from 'drizzle-orm';
import { document, documentFile, documentTranslation } from '../db/schema';
import { documentsAwaitingAcceptance, grantedDocuments, type DeliveryOptions } from './grants';
import type { Db } from '../db';

/*
 * What the gated `/access` page lists, in one place, because two readers must
 * agree on it: the page, which offers "Download PDF" and "Download all", and
 * the "Download all" route, which zips exactly the files the page offered.
 * A second copy of this query is how a bundle would come to carry a file the
 * page never showed, or leave out one it did.
 */

/**
 * The latest of the document's own edit and its current file, as the public
 * documents page computes it, so a document reads the same date on both.
 */
const updatedAt = sql`greatest(${document.updatedAt}, (
	select max(${documentFile.createdAt}) from ${documentFile}
	where ${documentFile.documentId} = ${document.id} and ${documentFile.isCurrent}
))`.mapWith(document.updatedAt);

export interface GrantedDocument {
	documentId: string;
	slug: string;
	title: string;
	summary: string | null;
	/** Null when the document has no current file in the reader's locale. */
	fileId: string | null;
	filename: string | null;
	/** Stored, before the watermark; what the page weighs against the bundle ceiling. */
	sizeBytes: number | null;
	version: number | null;
	validUntil: Date | null;
	updatedAt: Date;
}

/**
 * Every document the requester may download now, with the current file in the
 * reader's locale. `expiresAt` is the soonest end across them — the date some
 * of this list starts disappearing — and `endsTogether` says whether every
 * document ends that same day, which decides whether the page may say "your access ends"
 * or only that some of it does.
 */
export async function grantedDocumentList(
	db: Db,
	requesterId: string,
	options: DeliveryOptions & { locale: string }
): Promise<{ documents: GrantedDocument[]; expiresAt: Date | null; endsTogether: boolean }> {
	const granted = await grantedDocuments(db, requesterId, { locales: options.locales });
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
			updatedAt
		})
		.from(document)
		.leftJoin(
			documentTranslation,
			and(
				eq(documentTranslation.documentId, document.id),
				eq(documentTranslation.locale, options.locale)
			)
		)
		// The current file for the viewer's locale. Grants reference the
		// *document*, so a holder always receives the current version — spec §9's
		// document-supersession case.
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
	// By the day the page prints (`formatDay` is UTC), not the instant: two
	// grants approved minutes apart end on the same day, and saying "some of
	// these documents" about them would be needlessly alarming.
	const day = (date: Date) => date.toISOString().slice(0, 10);

	return {
		expiresAt: soonest,
		endsTogether: granted.every((row) => day(row.expiresAt) === day(soonest)),
		documents: rows.map((row) => ({ ...row, title: row.title ?? row.slug }))
	};
}

/** The files "Download PDF" is offered for, in the page's order — and so what "Download all" zips. */
export function readyFileIds(documents: readonly GrantedDocument[]): string[] {
	return documents.flatMap((row) => (row.fileId ? [row.fileId] : []));
}

export interface WaitingDocument {
	documentId: string;
	slug: string;
	title: string;
	summary: string | null;
	updatedAt: Date;
}

/**
 * Documents an outstanding agreement will open (`documentsAwaitingAcceptance`),
 * less any the requester can already download through another grant.
 */
export async function waitingDocumentList(
	db: Db,
	requesterId: string,
	options: { locale: string; granted: readonly GrantedDocument[] }
): Promise<WaitingDocument[]> {
	const downloadable = new Set(options.granted.map((row) => row.documentId));
	const ids = (await documentsAwaitingAcceptance(db, requesterId)).filter(
		(id) => !downloadable.has(id)
	);
	if (ids.length === 0) return [];

	const rows = await db
		.select({
			documentId: document.id,
			slug: document.slug,
			title: documentTranslation.title,
			summary: documentTranslation.summary,
			updatedAt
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

	return rows.map((row) => ({ ...row, title: row.title ?? row.slug }));
}
