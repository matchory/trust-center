import { and, asc, eq, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import { GATED_TIERS, type DocumentStatus, type DocumentTier } from '../../content-types';
import { pickInAnyLanguage, pickTranslation } from '../../i18n/locale';
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import { recordEvent, type AuditActor } from '../audit';
import type { Db } from '../db';
import { contentDate } from './content-date';
import {
	certification,
	document,
	documentCategory,
	documentCategoryTranslation,
	documentFile,
	documentTranslation,
	postureStatement
} from '../db/schema';
import { documentCategories } from './categories';
import { lastPosition, positionAfterMove, writeOrder } from './positions';

export type { DocumentStatus, DocumentTier } from '../../content-types';

export interface PublicDocumentFile {
	id: string;
	locale: string;
	version: number;
	filename: string;
	sizeBytes: number;
	sha256: string;
	validFrom: Date | null;
	validUntil: Date | null;
}

export interface PublicDocument {
	id: string;
	slug: string;
	tier: DocumentTier;
	title: string;
	summary: string | null;
	translationLocale: string;
	isTranslationFallback: boolean;
	file: PublicDocumentFile | null;
	isFileFallback: boolean;
	updatedAt: Date;
}

export interface PublicDocumentCategory {
	id: string;
	slug: string;
	name: string;
	nameLocale: string;
	isNameFallback: boolean;
	documents: PublicDocument[];
}

export function publishedDocument() {
	return eq(document.status, 'published');
}

/** Read without a session: a gated document's file must never be named by such a query. */
export function publicDocument() {
	return and(publishedDocument(), eq(document.tier, 'public'));
}

export function gatedDocument() {
	return and(publishedDocument(), inArray(document.tier, [...GATED_TIERS]));
}

export const isGated = (row: { status: string; tier: string }): boolean =>
	row.status === 'published' && row.tier !== 'public';

export async function hasGatedDocuments(db: Db): Promise<boolean> {
	const [row] = await db
		.select({ one: sql`1` })
		.from(document)
		.where(gatedDocument())
		.limit(1);
	return row !== undefined;
}

export const documentUpdatedAt = sql`greatest(${document.contentChangedAt}, (
	select max(${documentFile.createdAt}) from ${documentFile}
	where ${documentFile.documentId} = ${document.id} and ${documentFile.isCurrent}
))`.mapWith(document.contentChangedAt);

export const PORTAL_TIERS = ['public', 'request', 'nda'] as const satisfies readonly DocumentTier[];

/** Listed tiers are named, not derived, so a new tier is never shown by omission. */
export function portalDocument() {
	return and(publishedDocument(), inArray(document.tier, [...PORTAL_TIERS]));
}

/** Any enabled language rather than none; a file in a language since switched off stays hidden. */
export function pickPublicFile<T extends { locale: string }>(
	files: readonly T[],
	opts: { locale: string; defaultLocale: string }
) {
	const { locales } = getConfig();
	return pickInAnyLanguage(
		files
			.filter((file) => locales.includes(file.locale))
			.toSorted((a, b) => locales.indexOf(a.locale) - locales.indexOf(b.locale)),
		opts.locale,
		opts.defaultLocale
	);
}

/** Files are fetched for the public tier only, so a gated document's file id never leaves the database. */
async function listDocumentsByTier(
	db: Db,
	visible: SQL | undefined,
	opts: { locale: string; defaultLocale: string }
): Promise<PublicDocumentCategory[]> {
	const rows = await db
		.select({
			categoryId: documentCategory.id,
			categorySlug: documentCategory.slug,
			documentId: document.id,
			documentSlug: document.slug,
			documentTier: document.tier,
			updatedAt: documentUpdatedAt
		})
		.from(document)
		.innerJoin(documentCategory, eq(document.categoryId, documentCategory.id))
		.where(visible)
		.orderBy(
			asc(documentCategory.position),
			asc(documentCategory.slug),
			asc(document.position),
			asc(document.slug)
		);

	if (rows.length === 0) return [];

	const documentIds = rows.map((row) => row.documentId);
	const fileDocumentIds = rows
		.filter((row) => row.documentTier === 'public')
		.map((row) => row.documentId);
	const categoryIds = [...new Set(rows.map((row) => row.categoryId))];

	const [categoryNames, titles, files] = await Promise.all([
		db
			.select()
			.from(documentCategoryTranslation)
			.where(inArray(documentCategoryTranslation.categoryId, categoryIds)),
		db
			.select()
			.from(documentTranslation)
			.where(inArray(documentTranslation.documentId, documentIds)),
		fileDocumentIds.length === 0
			? []
			: db
					.select()
					.from(documentFile)
					.where(
						and(inArray(documentFile.documentId, fileDocumentIds), eq(documentFile.isCurrent, true))
					)
	]);

	const namesByCategory = groupByKey(categoryNames, (row) => row.categoryId);
	const titlesByDocument = groupByKey(titles, (row) => row.documentId);
	const filesByDocument = groupByKey(files, (row) => row.documentId);

	const result: PublicDocumentCategory[] = [];

	for (const categoryId of categoryIds) {
		const pickedName = pickTranslation(
			(namesByCategory.get(categoryId) ?? []).map((row) => ({
				locale: row.locale,
				value: row.name
			})),
			opts.locale,
			opts.defaultLocale
		);
		if (!pickedName) continue;

		const documents: PublicDocument[] = [];

		for (const row of rows.filter((candidate) => candidate.categoryId === categoryId)) {
			const pickedTitle = pickTranslation(
				(titlesByDocument.get(row.documentId) ?? []).map((translation) => ({
					locale: translation.locale,
					value: translation
				})),
				opts.locale,
				opts.defaultLocale
			);
			if (!pickedTitle) continue;

			const pickedFile = pickPublicFile(filesByDocument.get(row.documentId) ?? [], opts);

			documents.push({
				id: row.documentId,
				slug: row.documentSlug,
				tier: row.documentTier as DocumentTier,
				title: pickedTitle.value.title,
				summary: pickedTitle.value.summary,
				translationLocale: pickedTitle.locale,
				isTranslationFallback: pickedTitle.isFallback,
				file: pickedFile
					? {
							id: pickedFile.value.id,
							locale: pickedFile.value.locale,
							version: pickedFile.value.version,
							filename: pickedFile.value.filename,
							sizeBytes: pickedFile.value.sizeBytes,
							sha256: pickedFile.value.sha256,
							validFrom: pickedFile.value.validFrom,
							validUntil: pickedFile.value.validUntil
						}
					: null,
				isFileFallback: pickedFile?.isFallback ?? false,
				updatedAt: row.updatedAt
			});
		}

		if (documents.length === 0) continue;

		const category = rows.find((row) => row.categoryId === categoryId);
		result.push({
			id: categoryId,
			slug: category?.categorySlug ?? '',
			name: pickedName.value,
			nameLocale: pickedName.locale,
			isNameFallback: pickedName.isFallback,
			documents
		});
	}

	return result;
}

export function listPublicDocuments(
	db: Db,
	opts: { locale: string; defaultLocale: string }
): Promise<PublicDocumentCategory[]> {
	return listDocumentsByTier(db, publicDocument(), opts);
}

export function listPortalDocuments(
	db: Db,
	opts: { locale: string; defaultLocale: string }
): Promise<PublicDocumentCategory[]> {
	return listDocumentsByTier(db, portalDocument(), opts);
}

export const HOME_DOCUMENTS = 5;

/** Taken from the documents page's own list, so nothing that page would hide can show here. */
export async function homeDocuments(
	db: Db,
	categories: readonly PublicDocumentCategory[]
): Promise<PublicDocument[]> {
	const pinned = await db
		.select({ id: document.id })
		.from(document)
		.where(isNotNull(document.pinPosition))
		.orderBy(asc(document.pinPosition));
	const listed = new Map(
		categories.flatMap((category) => category.documents).map((doc) => [doc.id, doc])
	);
	return pinned.flatMap((row) => listed.get(row.id) ?? []).slice(0, HOME_DOCUMENTS);
}

export async function getPublicDocument(
	db: Db,
	slug: string,
	opts: { locale: string; defaultLocale: string }
): Promise<PublicDocument | null> {
	const categories = await listPublicDocuments(db, opts);
	return (
		categories.flatMap((category) => category.documents).find((doc) => doc.slug === slug) ?? null
	);
}

export interface AdminDocumentRow {
	id: string;
	slug: string;
	categoryId: string;
	tier: DocumentTier;
	status: DocumentStatus;
	position: number;
	pinPosition: number | null;
	titles: Record<string, string>;
	updatedAt: Date;
}

export interface AdminDocumentFile {
	id: string;
	locale: string;
	version: number;
	filename: string;
	contentType: string;
	sizeBytes: number;
	pageCount: number | null;
	hasThumbnail: boolean;
	sha256: string;
	validFrom: Date | null;
	validUntil: Date | null;
	isCurrent: boolean;
	createdAt: Date;
}

export interface AdminDocument extends AdminDocumentRow {
	ownerStaffId: string | null;
	reviewIntervalDays: number | null;
	reviewedAt: Date | null;
	translations: { locale: string; title: string; summary: string | null }[];
	files: AdminDocumentFile[];
}

export async function listDocumentsForAdmin(
	db: Db,
	only: { categoryId?: string } = {}
): Promise<AdminDocumentRow[]> {
	const rows = await db
		.select()
		.from(document)
		.where(only.categoryId ? eq(document.categoryId, only.categoryId) : undefined)
		.orderBy(asc(document.position), asc(document.slug));
	if (rows.length === 0) return [];

	const titles = await db
		.select()
		.from(documentTranslation)
		.where(
			inArray(
				documentTranslation.documentId,
				rows.map((row) => row.id)
			)
		);
	const byDocument = groupByKey(titles, (row) => row.documentId);

	return rows.map((row) => ({
		id: row.id,
		slug: row.slug,
		categoryId: row.categoryId,
		tier: row.tier as DocumentTier,
		status: row.status as DocumentStatus,
		position: row.position,
		pinPosition: row.pinPosition,
		updatedAt: row.updatedAt,
		titles: Object.fromEntries(
			(byDocument.get(row.id) ?? []).map((translation) => [translation.locale, translation.title])
		)
	}));
}

export async function getDocumentForAdmin(db: Db, id: string): Promise<AdminDocument | null> {
	const [row] = await db.select().from(document).where(eq(document.id, id)).limit(1);
	if (!row) return null;

	const [translations, files] = await Promise.all([
		db.select().from(documentTranslation).where(eq(documentTranslation.documentId, id)),
		db
			.select({
				id: documentFile.id,
				locale: documentFile.locale,
				version: documentFile.version,
				filename: documentFile.filename,
				contentType: documentFile.contentType,
				sizeBytes: documentFile.sizeBytes,
				pageCount: documentFile.pageCount,
				hasThumbnail: sql<boolean>`${documentFile.thumbnailKey} is not null`,
				sha256: documentFile.sha256,
				validFrom: documentFile.validFrom,
				validUntil: documentFile.validUntil,
				isCurrent: documentFile.isCurrent,
				createdAt: documentFile.createdAt
			})
			.from(documentFile)
			.where(eq(documentFile.documentId, id))
			.orderBy(asc(documentFile.locale), asc(documentFile.version))
	]);

	return {
		id: row.id,
		slug: row.slug,
		categoryId: row.categoryId,
		tier: row.tier as DocumentTier,
		status: row.status as DocumentStatus,
		position: row.position,
		pinPosition: row.pinPosition,
		ownerStaffId: row.ownerStaffId,
		reviewIntervalDays: row.reviewIntervalDays,
		reviewedAt: row.reviewedAt,
		updatedAt: row.updatedAt,
		titles: Object.fromEntries(translations.map((t) => [t.locale, t.title])),
		translations: translations.map((t) => ({
			locale: t.locale,
			title: t.title,
			summary: t.summary
		})),
		files
	};
}

export async function createDocument(
	db: Db,
	input: { slug: string; categoryId: string; tier?: DocumentTier; position?: number }
): Promise<string> {
	const [row] = await db
		.insert(document)
		.values({
			slug: input.slug,
			categoryId: input.categoryId,
			tier: input.tier ?? 'public',
			position:
				input.position ?? lastPosition(document.position, document.categoryId, input.categoryId)
		})
		.returning({ id: document.id });

	if (!row) throw new Error('failed to insert document');
	return row.id;
}

export async function updateDocument(
	db: Db,
	id: string,
	input: Partial<{
		slug: string;
		categoryId: string;
		tier: DocumentTier;
		status: DocumentStatus;
		ownerStaffId: string | null;
		reviewIntervalDays: number | null;
		reviewedAt: Date;
		reviewedByStaffId: string;
	}>
): Promise<boolean> {
	const now = new Date();
	const changed = await db
		.update(document)
		.set({
			...input,
			updatedAt: now,
			contentChangedAt: contentDate(document.contentChangedAt, now, [
				[document.slug, input.slug],
				[document.categoryId, input.categoryId],
				[document.tier, input.tier],
				[document.status, input.status]
			]),
			...(input.categoryId !== undefined && {
				position: positionAfterMove(document.position, document.categoryId, input.categoryId)
			})
		})
		.where(eq(document.id, id))
		.returning({ id: document.id });
	return changed.length > 0;
}

export const reorderDocuments = (db: Db, categoryId: string, ids: readonly string[]) =>
	writeOrder(db, document, ids, eq(document.categoryId, categoryId));

/**
 * Dates (`homeChangedAt`) every document whose place among the pins changed, unpinned ones too.
 * Places are compared, not stored numbers: a deleted pin leaves a gap in those.
 */
export async function setDocumentPins(
	db: Db,
	before: readonly string[],
	ids: readonly string[]
): Promise<void> {
	const homeChangedAt = new Date();

	const unpinned = before.filter((id) => !ids.includes(id));
	if (unpinned.length > 0) {
		await db
			.update(document)
			.set({ pinPosition: null, homeChangedAt })
			.where(inArray(document.id, unpinned));
	}
	for (const [pinPosition, id] of ids.entries()) {
		await db
			.update(document)
			.set({ pinPosition, ...(before[pinPosition] !== id && { homeChangedAt }) })
			.where(eq(document.id, id));
	}
}

/**
 * Locks the rows the delete's `set null` cascade will update, in id order and before the
 * document. Posture and certification writers lock their lists in id order (`lockedOrder`), and
 * the cascade's own order could deadlock with them.
 */
async function lockDocumentLinks(db: Db, id: string): Promise<Set<string>> {
	const statements = await db
		.select({ id: postureStatement.id })
		.from(postureStatement)
		.where(eq(postureStatement.linkDocumentId, id))
		.orderBy(asc(postureStatement.id))
		.for('no key update');
	const certifications = await db
		.select({ id: certification.id })
		.from(certification)
		.where(eq(certification.certificateDocumentId, id))
		.orderBy(asc(certification.id))
		.for('no key update');
	return new Set([...statements, ...certifications].map((row) => row.id));
}

class LinkAdded extends Error {}

/**
 * A link written between the two locks is in neither, so links are read again under the
 * document's lock, and an unlocked one starts over. Each try is a savepoint: rolling it back
 * releases its locks, and waiting for the new row while holding them could deadlock.
 */
export async function lockDocumentForDelete(db: Db, id: string): Promise<DocumentStatus | null> {
	for (;;) {
		try {
			return await db.transaction(async (tx) => {
				const locked = await lockDocumentLinks(tx, id);
				const [row] = await tx
					.select({ status: document.status })
					.from(document)
					.where(eq(document.id, id))
					.for('update');
				if (!row) return null;
				const linked = [
					...(await tx
						.select({ id: postureStatement.id })
						.from(postureStatement)
						.where(eq(postureStatement.linkDocumentId, id))),
					...(await tx
						.select({ id: certification.id })
						.from(certification)
						.where(eq(certification.certificateDocumentId, id)))
				];
				if (linked.some((link) => !locked.has(link.id))) throw new LinkAdded();
				return row.status as DocumentStatus;
			});
		} catch (cause) {
			if (!(cause instanceof LinkAdded)) throw cause;
		}
	}
}

/**
 * Returns storage keys the caller deletes after its commit: deleted inside the transaction, a
 * rollback would leave rows naming objects that are gone.
 */
export async function deleteDocument(
	db: Db,
	input: {
		id: string;
		actor: AuditActor;
		ip: string | undefined;
		ua?: string;
		name?: string;
	}
): Promise<string[]> {
	const files = await db
		.select({ storageKey: documentFile.storageKey, thumbnailKey: documentFile.thumbnailKey })
		.from(documentFile)
		.where(eq(documentFile.documentId, input.id));

	await db.delete(document).where(eq(document.id, input.id));

	await recordEvent(db, {
		action: 'document.deleted',
		actor: input.actor,
		subjectType: 'document',
		subjectId: input.id,
		ip: input.ip,
		ua: input.ua,
		meta: { name: input.name, files: files.length }
	});
	return files.flatMap(storedKeys);
}

export async function setDocumentTranslation(
	db: Db,
	documentId: string,
	locale: string,
	values: { title: string; summary: string | null }
): Promise<void> {
	await db
		.insert(documentTranslation)
		.values({ documentId, locale, ...values })
		.onConflictDoUpdate({
			target: [documentTranslation.documentId, documentTranslation.locale],
			set: values
		});
}

function storedKeys(file: { storageKey: string; thumbnailKey: string | null }): string[] {
	return file.thumbnailKey === null ? [file.storageKey] : [file.storageKey, file.thumbnailKey];
}

export interface NewDocumentFile {
	documentId: string;
	locale: string;
	storageKey: string;
	thumbnailKey?: string | null;
	sha256: string;
	sizeBytes: number;
	filename: string;
	contentType: string;
	pageCount?: number | null;
	validFrom: Date | null;
	validUntil: Date | null;
	uploadedByStaffId: string | null;
	uploadedByServicePrincipalId?: string | null;
}

/** The current row is cleared before the insert: a partial unique index allows only one at a time. */
export async function addDocumentFile(db: Db, input: NewDocumentFile): Promise<string> {
	return db.transaction(async (tx) => {
		const [highest] = await tx
			.select({ version: sql<number>`coalesce(max(${documentFile.version}), 0)` })
			.from(documentFile)
			.where(
				and(eq(documentFile.documentId, input.documentId), eq(documentFile.locale, input.locale))
			);

		await tx
			.update(documentFile)
			.set({ isCurrent: false })
			.where(
				and(
					eq(documentFile.documentId, input.documentId),
					eq(documentFile.locale, input.locale),
					eq(documentFile.isCurrent, true)
				)
			);

		const [row] = await tx
			.insert(documentFile)
			.values({ ...input, version: Number(highest?.version ?? 0) + 1, isCurrent: true })
			.returning({ id: documentFile.id });

		if (!row) throw new Error('failed to insert document file');
		await touchDocument(tx, input.documentId);
		return row.id;
	});
}

/** For its texts and files. A pending publish is pinned to the version, so both must move it. */
export async function touchDocument(db: Pick<Db, 'update'>, documentId: string): Promise<void> {
	const now = new Date();
	await db
		.update(document)
		.set({ updatedAt: now, contentChangedAt: now })
		.where(eq(document.id, documentId));
}

/** Returns the storage keys for the caller to delete after its commit. */
export async function deleteDocumentFile(
	db: Db,
	input: {
		fileId: string;
		documentId: string;
		actor: AuditActor;
		ip: string | undefined;
		ua?: string;
	}
): Promise<string[] | null> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.delete(documentFile)
			.where(and(eq(documentFile.id, input.fileId), eq(documentFile.documentId, input.documentId)))
			.returning({
				storageKey: documentFile.storageKey,
				thumbnailKey: documentFile.thumbnailKey
			});
		if (!row) return null;

		await touchDocument(tx, input.documentId);
		await recordEvent(tx, {
			action: 'document_file.deleted',
			actor: input.actor,
			subjectType: 'document_file',
			subjectId: input.fileId,
			ip: input.ip,
			ua: input.ua,
			meta: {
				documentId: input.documentId
			}
		});
		return storedKeys(row);
	});
}

export interface AdminCategory {
	id: string;
	slug: string;
	position: number;
	updatedAt: Date;
	names: Record<string, string>;
}

export async function listCategories(db: Db): Promise<AdminCategory[]> {
	return (await documentCategories.list(db)).map(({ id, slug, position, updatedAt, names }) => ({
		id,
		slug,
		position,
		updatedAt,
		names
	}));
}

export const createCategory = documentCategories.create;
export const updateCategory = documentCategories.update;
export const deleteCategory = documentCategories.delete;

export function setCategoryTranslation(
	db: Db,
	categoryId: string,
	locale: string,
	values: { name: string }
): Promise<void> {
	return documentCategories.setTranslation(db, categoryId, locale, values);
}
