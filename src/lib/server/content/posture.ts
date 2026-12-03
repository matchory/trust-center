import { and, asc, eq, inArray } from 'drizzle-orm';
import {
	MAX_PUBLIC_POSTURE_STATEMENTS,
	type DocumentTier,
	type PortalSectionKey,
	type PostureLinkKind,
	type PostureStatus
} from '../../content-types';
import { pickTranslation } from '../../i18n/locale';
import type { Db } from '../db';
import { publishedDocument } from './documents';
import {
	document,
	documentFile,
	postureStatement,
	postureStatementTranslation
} from '../db/schema';

export interface PublicPostureStatement {
	id: string;
	slug: string;
	label: string;
	statement: string;
	status: PostureStatus;
	link:
		| { kind: 'document'; documentId: string; fileId: string | null; tier: DocumentTier }
		| { kind: 'section'; section: PortalSectionKey }
		| { kind: 'url'; url: string }
		| null;
	translationLocale: string;
	isTranslationFallback: boolean;
}

/** On the portal at all; exported so the "last updated" date counts by the list's own rule. */
export function publishedPosture() {
	return eq(postureStatement.published, true);
}

/**
 * Published statements in operator order, at most six.
 *
 * A statement with no translation in either the visitor's or the default locale
 * is left out rather than returned blank, and the cap is applied after that, so
 * an untranslated row never takes one of the six places from a readable one.
 */
export async function listPublicPostureStatements(
	db: Db,
	opts: { locale: string; defaultLocale: string }
): Promise<PublicPostureStatement[]> {
	const rows = await db
		.select()
		.from(postureStatement)
		.where(publishedPosture())
		.orderBy(asc(postureStatement.position), asc(postureStatement.slug));

	if (rows.length === 0) return [];

	const documentIds = rows
		.map((row) => row.linkDocumentId)
		.filter((id): id is string => id !== null);

	const [translations, documents, files] = await Promise.all([
		db
			.select()
			.from(postureStatementTranslation)
			.where(
				inArray(
					postureStatementTranslation.statementId,
					rows.map((row) => row.id)
				)
			),
		documentIds.length === 0
			? Promise.resolve([])
			: db
					.select({ id: document.id, tier: document.tier })
					.from(document)
					// A draft or archived document is not offered at all: the
					// request tier's own page would 404 it, so a link to it is a
					// dead end the visitor cannot tell from a working one.
					.where(and(inArray(document.id, documentIds), publishedDocument())),
		documentIds.length === 0
			? Promise.resolve([])
			: db
					.select({
						documentId: documentFile.documentId,
						fileId: documentFile.id,
						locale: documentFile.locale
					})
					.from(documentFile)
					.where(
						and(inArray(documentFile.documentId, documentIds), eq(documentFile.isCurrent, true))
					)
	]);

	const result: PublicPostureStatement[] = [];

	for (const row of rows) {
		const text = pickTranslation(
			translations
				.filter((item) => item.statementId === row.id)
				.map((item) => ({ locale: item.locale, value: item })),
			opts.locale,
			opts.defaultLocale
		);
		if (!text) continue;

		result.push({
			id: row.id,
			slug: row.slug,
			label: text.value.label,
			statement: text.value.statement,
			status: row.status as PostureStatus,
			link: resolveLink(row, documents, files, opts),
			translationLocale: text.locale,
			isTranslationFallback: text.isFallback
		});

		if (result.length === MAX_PUBLIC_POSTURE_STATEMENTS) break;
	}

	return result;
}

function resolveLink(
	row: typeof postureStatement.$inferSelect,
	documents: { id: string; tier: string }[],
	files: { documentId: string; fileId: string; locale: string }[],
	opts: { locale: string; defaultLocale: string }
): PublicPostureStatement['link'] {
	if (row.linkKind === 'section' && row.linkSection) {
		return { kind: 'section', section: row.linkSection as PortalSectionKey };
	}
	if (row.linkKind === 'url' && row.linkUrl) return { kind: 'url', url: row.linkUrl };

	if (row.linkKind === 'document' && row.linkDocumentId) {
		const target = documents.find((item) => item.id === row.linkDocumentId);
		if (!target) return null;

		// A gated document's file id never leaves the server: the documents list
		// withholds it, and this is public page data. For a public one it is null
		// when there is no file in the visitor's locale or the default, and the
		// panel then offers no link rather than a download that would 404.
		const file =
			target.tier !== 'public'
				? null
				: pickTranslation(
						files
							.filter((item) => item.documentId === target.id)
							.map((item) => ({ locale: item.locale, value: item.fileId })),
						opts.locale,
						opts.defaultLocale
					);

		return {
			kind: 'document',
			documentId: target.id,
			fileId: file?.value ?? null,
			tier: target.tier as DocumentTier
		};
	}

	return null;
}

export interface AdminPosture {
	id: string;
	slug: string;
	status: PostureStatus;
	linkKind: PostureLinkKind;
	linkDocumentId: string | null;
	linkSection: PortalSectionKey | null;
	linkUrl: string | null;
	published: boolean;
	position: number;
	translations: { locale: string; label: string; statement: string }[];
}

export async function listPostureForAdmin(db: Db): Promise<AdminPosture[]> {
	const rows = await db
		.select()
		.from(postureStatement)
		.orderBy(asc(postureStatement.position), asc(postureStatement.slug));
	if (rows.length === 0) return [];

	const translations = await db
		.select()
		.from(postureStatementTranslation)
		.where(
			inArray(
				postureStatementTranslation.statementId,
				rows.map((row) => row.id)
			)
		);

	return rows.map((row) => ({
		...row,
		status: row.status as PostureStatus,
		linkKind: row.linkKind as PostureLinkKind,
		linkSection: row.linkSection as PortalSectionKey | null,
		translations: translations
			.filter((item) => item.statementId === row.id)
			.map((item) => ({ locale: item.locale, label: item.label, statement: item.statement }))
	}));
}

export async function getPostureForAdmin(db: Db, id: string): Promise<AdminPosture | null> {
	return (await listPostureForAdmin(db)).find((row) => row.id === id) ?? null;
}

export async function createPosture(
	db: Db,
	input: { slug: string; position?: number }
): Promise<string> {
	const [row] = await db
		.insert(postureStatement)
		.values({ ...input, position: input.position ?? 0 })
		.returning({ id: postureStatement.id });

	if (!row) throw new Error('failed to insert posture statement');
	return row.id;
}

export async function updatePosture(
	db: Db,
	id: string,
	input: Partial<{
		slug: string;
		status: PostureStatus;
		linkKind: PostureLinkKind;
		linkDocumentId: string | null;
		linkSection: PortalSectionKey | null;
		linkUrl: string | null;
		published: boolean;
		position: number;
	}>
): Promise<boolean> {
	const changed = await db
		.update(postureStatement)
		.set({ ...input, updatedAt: new Date() })
		.where(eq(postureStatement.id, id))
		.returning({ id: postureStatement.id });
	return changed.length > 0;
}

/** Whether a row went: the caller records the deletion only when one did. */
export async function deletePosture(db: Db, id: string): Promise<boolean> {
	const gone = await db
		.delete(postureStatement)
		.where(eq(postureStatement.id, id))
		.returning({ id: postureStatement.id });
	return gone.length > 0;
}

export async function setPostureTranslation(
	db: Db,
	statementId: string,
	locale: string,
	values: { label: string; statement: string }
): Promise<void> {
	await db
		.insert(postureStatementTranslation)
		.values({ statementId, locale, ...values })
		.onConflictDoUpdate({
			target: [postureStatementTranslation.statementId, postureStatementTranslation.locale],
			set: values
		});
}
