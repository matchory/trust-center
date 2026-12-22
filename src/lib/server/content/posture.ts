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
import { lastPosition, writeOrder } from './positions';
import {
	document,
	documentFile,
	postureStatement,
	postureStatementTranslation
} from '../db/schema';
import type { PublicPostureStatement } from '../../portal/stand';

export function publishedPosture() {
	return eq(postureStatement.published, true);
}

/** The cap is applied after untranslated rows are dropped, so none of them takes a place. */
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

		// This is public page data: a gated document's file id must not reach it.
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
	updatedAt: Date;
	translations: { locale: string; label: string; statement: string }[];
}

export async function listPostureForAdmin(
	db: Db,
	only: { id?: string } = {}
): Promise<AdminPosture[]> {
	const rows = await db
		.select()
		.from(postureStatement)
		.where(only.id ? eq(postureStatement.id, only.id) : undefined)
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
	return (await listPostureForAdmin(db, { id }))[0] ?? null;
}

export async function createPosture(db: Db, input: { slug: string }): Promise<string> {
	const [row] = await db
		.insert(postureStatement)
		.values({ ...input, position: lastPosition(postureStatement.position) })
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
	}> & { last?: boolean }
): Promise<boolean> {
	const { last, ...values } = input;
	const changed = await db
		.update(postureStatement)
		.set({
			...values,
			...(last && { position: lastPosition(postureStatement.position) }),
			updatedAt: new Date()
		})
		.where(eq(postureStatement.id, id))
		.returning({ id: postureStatement.id });
	return changed.length > 0;
}

/** The caller holds a lock on every row. */
export async function reorderPosture(
	db: Db,
	ids: readonly string[],
	flipped: { published: string[]; withdrawn: string[] }
): Promise<void> {
	await writeOrder(db, postureStatement, ids);
	const flip = (rows: string[], published: boolean) =>
		db
			.update(postureStatement)
			.set({ published, updatedAt: new Date() })
			.where(inArray(postureStatement.id, rows));
	await flip(flipped.withdrawn, false);
	await flip(flipped.published, true);
}

export async function stampHome(db: Db): Promise<void> {
	await db.update(postureStatement).set({ homeChangedAt: new Date() }).where(publishedPosture());
}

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
