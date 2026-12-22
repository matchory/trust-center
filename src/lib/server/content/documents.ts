import { and, asc, eq, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import { GATED_TIERS, type DocumentStatus, type DocumentTier } from '../../content-types';
import { pickTranslation } from '../../i18n/locale';
import { groupByKey } from '../collections';
import { recordEvent, type AuditActor } from '../audit';
import type { Db } from '../db';
import {
	certification,
	document,
	documentCategory,
	documentCategoryTranslation,
	documentFile,
	documentTranslation,
	postureStatement
} from '../db/schema';
import type { Confirmation } from '../ops/define';
import { documentCategories } from './categories';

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
	/** The locale the title and summary were actually taken from. */
	translationLocale: string;
	isTranslationFallback: boolean;
	/** Always `null` for a gated tier — see `listDocumentsByTier`. */
	file: PublicDocumentFile | null;
	isFileFallback: boolean;
	/**
	 * The later of the document's last edit and its newest current file. An
	 * upload stamps the document row too (`addDocumentFile`), but a file row
	 * written any other way does not, and a new version is the change a reviewer
	 * most wants dated. Carried for gated rows too: a date is not a download URL.
	 */
	updatedAt: Date;
}

export interface PublicDocumentCategory {
	id: string;
	slug: string;
	name: string;
	/** The locale the name was actually taken from — the portal labels fallbacks. */
	nameLocale: string;
	isNameFallback: boolean;
	documents: PublicDocument[];
}

/**
 * What makes a document public at all: a draft or archived one is neither listed
 * nor searchable. Exported so the search reads the same predicate the list does
 * rather than a copy that could drift.
 */
export function publishedDocument() {
	return eq(document.status, 'published');
}

/**
 * Whether any published document is gated. With none, nothing can be shared with
 * a requester and a request could be filed, confirmed and approved for nothing,
 * so the header offers neither "Your documents" nor "Request access", and the
 * request page, its action, the sitemap and the expiry mail follow the same
 * answer. `GATED_TIERS` is the gated routes' own list, and the tiers
 * `requestableDocuments` offers.
 */
export async function hasGatedDocuments(db: Db): Promise<boolean> {
	const [row] = await db
		.select({ one: sql`1` })
		.from(document)
		.where(and(publishedDocument(), inArray(document.tier, [...GATED_TIERS])))
		.limit(1);
	return row !== undefined;
}

/**
 * The latest of the document's own edit and its current file. One expression,
 * so a document reads the same date on the public list and on `/access`.
 */
export const documentUpdatedAt = sql`greatest(${document.updatedAt}, (
	select max(${documentFile.createdAt}) from ${documentFile}
	where ${documentFile.documentId} = ${document.id} and ${documentFile.isCurrent}
))`.mapWith(document.updatedAt);

/** The tiers the documents page lists: every one, gated included. */
export const PORTAL_TIERS = ['public', 'request', 'nda'] as const satisfies readonly DocumentTier[];

/**
 * A document the documents page lists: published and in a listed tier. The tier
 * is a listed condition, not an omission, and `PORTAL_TIERS` is written out
 * rather than derived: a tier added later is neither listed nor searched until
 * it is added here (CLAUDE.md: a new tier never widens access by omission). The
 * search reads this predicate.
 */
export function portalDocument() {
	return and(publishedDocument(), inArray(document.tier, [...PORTAL_TIERS]));
}

/**
 * The portal read model, filtered to published documents in the given tiers in
 * the query rather than in the caller — the guarantee a gated document's file
 * never reaches public HTML, JSON, or the sitemap (spec §12) is only as good as
 * the narrowest place it is enforced.
 *
 * Files are fetched for public-tier documents only, so a gated document's file
 * id never leaves the database. A gated row therefore carries its title and
 * tier — enough for the portal to offer the request affordance — and nothing
 * that could be turned into a download URL.
 *
 * An entity with no translation in the requested locale and none in the
 * default locale is omitted rather than rendered untitled.
 */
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

			const pickedFile = pickTranslation(
				(filesByDocument.get(row.documentId) ?? []).map((file) => ({
					locale: file.locale,
					value: file
				})),
				opts.locale,
				opts.defaultLocale
			);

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

/** Published, public-tier documents. The sitemap and every public surface use this. */
export function listPublicDocuments(
	db: Db,
	opts: { locale: string; defaultLocale: string }
): Promise<PublicDocumentCategory[]> {
	return listDocumentsByTier(db, and(publishedDocument(), eq(document.tier, 'public')), opts);
}

/**
 * Every published document the documents page shows, gated ones included, so a
 * visitor can see that a report exists and ask for it. Gated rows carry a tier
 * and no file.
 */
export function listPortalDocuments(
	db: Db,
	opts: { locale: string; defaultLocale: string }
): Promise<PublicDocumentCategory[]> {
	return listDocumentsByTier(db, portalDocument(), opts);
}

/** The home page's places: how many documents may be pinned (spec "Documents: an explicit pin"). */
export const HOME_DOCUMENTS = 5;

/**
 * The documents the home page shows: the pinned ones the documents page lists,
 * in pin order. Taken from that page's own list rather than queried apart, so
 * the home page can never show a document the documents page would not (a
 * draft, an unlisted tier, one with no title in the reader's language or the
 * default one). A pinned document that is not on that list takes no place:
 * the home page then shows fewer than five.
 */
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

/** One published, public-tier document by slug, or null. */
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
	/** The place on the home page, or null when the document is not pinned. */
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
	/** Null for a non-PDF file and for every row stored before page counts were. */
	pageCount: number | null;
	sha256: string;
	validFrom: Date | null;
	validUntil: Date | null;
	isCurrent: boolean;
	createdAt: Date;
}

export interface AdminDocument extends AdminDocumentRow {
	translations: { locale: string; title: string; summary: string | null }[];
	files: AdminDocumentFile[];
}

export async function listDocumentsForAdmin(db: Db): Promise<AdminDocumentRow[]> {
	const rows = await db.select().from(document).orderBy(asc(document.position), asc(document.slug));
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

/**
 * The position after every document of the category: a new document, or one
 * moved into the category, goes last rather than at 0, where it would sort
 * among the first by slug, a place nobody chose.
 */
const lastIn = (categoryId: string) =>
	sql<number>`(SELECT coalesce(max(${document.position}) + 1, 0) FROM ${document} WHERE ${document.categoryId} = ${categoryId})`;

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
			position: input.position ?? lastIn(input.categoryId)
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
		position: number;
	}>
): Promise<boolean> {
	const changed = await db
		.update(document)
		.set({
			...input,
			updatedAt: new Date(),
			// Moved into another category, it goes last there; its old place
			// would sort it among that category's documents by a number from
			// another list.
			...(input.categoryId !== undefined &&
				input.position === undefined && {
					position: sql`CASE WHEN ${document.categoryId} IS DISTINCT FROM ${sql.param(input.categoryId, document.categoryId)} THEN ${lastIn(input.categoryId)} ELSE ${document.position} END`
				})
		})
		.where(eq(document.id, id))
		.returning({ id: document.id });
	return changed.length > 0;
}

/**
 * Writes `position = index` for each id, within the category. It does not
 * touch `updatedAt`: order is the list's, not part of a document's editable
 * version, so reordering never turns an open editor's save into a stale
 * conflict.
 */
export async function reorderDocuments(
	db: Db,
	categoryId: string,
	ids: readonly string[]
): Promise<void> {
	for (const [position, id] of ids.entries()) {
		await db
			.update(document)
			.set({ position })
			.where(and(eq(document.id, id), eq(document.categoryId, categoryId)));
	}
}

/**
 * Makes `ids` the pinned documents, in that order, and unpins every other.
 * Like an order, a pin is the list's and not part of a document's version, so
 * `updatedAt` stays and no open editor goes stale. The home page changed, so
 * each document that was pinned, was unpinned or changed its place is dated
 * (`homeChangedAt`), which the portal's "last updated" reads: an unpinned one
 * too, or taking the last pin off would date nothing.
 *
 * A place is where a document stands among the pins, not its stored number: a
 * deleted pin leaves a gap in those, and closing it moves nobody.
 */
export async function setDocumentPins(db: Db, ids: readonly string[]): Promise<void> {
	const pinned = await db
		.select({ id: document.id })
		.from(document)
		.where(isNotNull(document.pinPosition))
		.orderBy(asc(document.pinPosition));
	const before = pinned.map((row) => row.id);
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
 * Locks, in id order, every row the document's delete will change through a
 * `set null` foreign key: the posture statements and certifications that link
 * it. Called before the document's own row is locked.
 *
 * Without it the delete's cascade updates those rows in whatever order the
 * scan meets them, while posture and certification writers lock their whole
 * list in id order (`lockedOrder`): with two or more rows linking the
 * document, the two could each hold a row the other waits for (40P01). Taken
 * in id order, before the document, both follow one order. A writer that sets
 * a link to this document checks it under a key-share lock, which waits for
 * the delete's lock on the document, so that lock comes last here.
 * Returns the ids it locked.
 */
async function lockDocumentLinks(db: Db, id: string): Promise<Set<string>> {
	const statements = await db
		.select({ id: postureStatement.id })
		.from(postureStatement)
		.where(eq(postureStatement.linkDocumentId, id))
		.orderBy(asc(postureStatement.id))
		.for('update');
	const certifications = await db
		.select({ id: certification.id })
		.from(certification)
		.where(eq(certification.certificateDocumentId, id))
		.orderBy(asc(certification.id))
		.for('update');
	return new Set([...statements, ...certifications].map((row) => row.id));
}

class LinkAdded extends Error {}

/**
 * Locks a document for its delete, its links first (`lockDocumentLinks`), and
 * returns its status, or null when there is none.
 *
 * A link written between those two locks is in neither, and the cascade would
 * take that row last, against the order. So the links are read again under the
 * document's lock, where no new one can be written, and one that was not
 * locked starts this over. Each try is a savepoint: rolling it back gives up
 * the locks it took, the document's included, which taking the new row while
 * holding them would turn into the very cycle this avoids.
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
 * Deletes a document with its files and records the event, inside the
 * caller's transaction, and returns the storage keys of the files. Their
 * objects are the caller's to delete once that transaction has committed:
 * deleted inside it, a rollback after the delete (a later statement, the
 * COMMIT, a confirmation around the operation) leaves rows naming objects
 * that are gone. Deleted after it, a store that fails leaves an object no row
 * names, which the storage sweep collects.
 */
export async function deleteDocument(
	db: Db,
	input: {
		id: string;
		actor: AuditActor;
		ip: string | undefined;
		ua?: string;
		/** The title as it read, for the event: the row is gone once it is written. */
		name?: string;
	}
): Promise<string[]> {
	const files = await db
		.select({ storageKey: documentFile.storageKey })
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
	return files.map((file) => file.storageKey);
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

export async function deleteDocumentTranslation(
	db: Db,
	documentId: string,
	locale: string
): Promise<void> {
	await db
		.delete(documentTranslation)
		.where(
			and(eq(documentTranslation.documentId, documentId), eq(documentTranslation.locale, locale))
		);
}

export interface NewDocumentFile {
	documentId: string;
	locale: string;
	storageKey: string;
	sha256: string;
	sizeBytes: number;
	filename: string;
	contentType: string;
	/** What the upload guard counted; omitted by a caller that has no count. */
	pageCount?: number | null;
	validFrom: Date | null;
	validUntil: Date | null;
	uploadedByStaffId: string | null;
	/** Set instead of the staff id when a service principal uploaded it. */
	uploadedByServicePrincipalId?: string | null;
}

/**
 * Adds the next version for a (document, locale), makes it current, and moves
 * the document's version (`touchDocument`).
 *
 * The order inside the transaction matters: the previous current row is
 * cleared *before* the new one is inserted, because the partial unique index
 * permits only one current file per (document, locale) at any instant. Two
 * concurrent uploads for the same pair race on the version unique index and
 * the loser is rejected — the right outcome for an operation a human performs.
 */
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

/**
 * A document's files are part of what its version stands for: a person
 * confirming a pending publish has read the draft's files, and the publish is
 * checked against the version it was asked under. A file added or removed
 * without moving that version would go live, or be missing, under a
 * confirmation given for something else.
 */
async function touchDocument(db: Pick<Db, 'update'>, documentId: string): Promise<void> {
	await db.update(document).set({ updatedAt: new Date() }).where(eq(document.id, documentId));
}

/**
 * Removes a file row and records the event, in one transaction, and returns
 * the row's storage key, whose object is the caller's to delete once its
 * transaction has committed, for the reason `deleteDocument` gives. Returns
 * null when the file did not exist on that document, and records nothing then,
 * so a double submit does not log a second deletion.
 */
export async function deleteDocumentFile(
	db: Db,
	input: {
		fileId: string;
		documentId: string;
		actor: AuditActor;
		ip: string | undefined;
		ua?: string;
		/** Set when a person confirmed an agent's pending deletion. */
		confirmation?: Confirmation;
	}
): Promise<string | null> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.delete(documentFile)
			// Scoped to the document in the path, so a file id from another
			// document deletes nothing and records no event under the wrong one.
			.where(and(eq(documentFile.id, input.fileId), eq(documentFile.documentId, input.documentId)))
			.returning({ storageKey: documentFile.storageKey });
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
				documentId: input.documentId,
				...input.confirmation
			}
		});
		return row.storageKey;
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
