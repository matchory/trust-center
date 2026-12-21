import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { pickTranslation } from '../../i18n/locale';
import type { Db } from '../db';
import { certification, certificationTranslation, document, documentFile } from '../db/schema';
import { publishedDocument } from './documents';
import type { PublicCertification } from '../../portal/stand';

/** On the portal at all; exported so the "last updated" date counts by the list's own rule. */
export function publishedCertification() {
	return eq(certification.published, true);
}

/** Whether the portal shows any certification: the one subscription topic with no section. */
export async function hasPublicCertification(db: Db): Promise<boolean> {
	const [row] = await db
		.select({ id: certification.id })
		.from(certification)
		.where(publishedCertification())
		.limit(1);
	return row !== undefined;
}

export async function listPublicCertifications(
	db: Db,
	opts: { locale: string; defaultLocale: string }
): Promise<PublicCertification[]> {
	const rows = await db
		.select()
		.from(certification)
		.where(publishedCertification())
		.orderBy(asc(certification.position), asc(certification.slug));

	if (rows.length === 0) return [];

	const ids = rows.map((row) => row.id);
	const documentIds = rows
		.map((row) => row.certificateDocumentId)
		.filter((id): id is string => id !== null);

	const [scopes, files] = await Promise.all([
		db
			.select()
			.from(certificationTranslation)
			.where(inArray(certificationTranslation.certificationId, ids)),
		documentIds.length === 0
			? Promise.resolve([])
			: db
					.select({
						documentId: documentFile.documentId,
						fileId: documentFile.id,
						locale: documentFile.locale
					})
					.from(documentFile)
					.innerJoin(document, eq(documentFile.documentId, document.id))
					.where(
						and(
							inArray(documentFile.documentId, documentIds),
							eq(documentFile.isCurrent, true),
							// The certificate link is only offered when the linked
							// document is itself publicly visible — otherwise the badge
							// would hand out a download the portal refuses to serve.
							eq(document.tier, 'public'),
							publishedDocument()
						)
					)
	]);

	const result: PublicCertification[] = [];

	for (const row of rows) {
		const scope = pickTranslation(
			scopes
				.filter((item) => item.certificationId === row.id)
				.map((item) => ({ locale: item.locale, value: item.scope })),
			opts.locale,
			opts.defaultLocale
		);
		if (!scope) continue;

		const file = row.certificateDocumentId
			? pickTranslation(
					files
						.filter((item) => item.documentId === row.certificateDocumentId)
						.map((item) => ({ locale: item.locale, value: item.fileId })),
					opts.locale,
					opts.defaultLocale
				)
			: null;

		result.push({
			id: row.id,
			slug: row.slug,
			framework: row.framework,
			issuer: row.issuer,
			scope: scope.value,
			scopeLocale: scope.locale,
			isScopeFallback: scope.isFallback,
			validFrom: row.validFrom,
			validUntil: row.validUntil,
			certificateFileId: file?.value ?? null
		});
	}

	return result;
}

export interface AdminCertification {
	id: string;
	slug: string;
	framework: string;
	issuer: string | null;
	validFrom: Date | null;
	validUntil: Date | null;
	certificateDocumentId: string | null;
	published: boolean;
	position: number;
	updatedAt: Date;
	translations: { locale: string; scope: string }[];
}

export async function listCertificationsForAdmin(db: Db): Promise<AdminCertification[]> {
	const rows = await db
		.select()
		.from(certification)
		.orderBy(asc(certification.position), asc(certification.slug));
	if (rows.length === 0) return [];

	const scopes = await db
		.select()
		.from(certificationTranslation)
		.where(
			inArray(
				certificationTranslation.certificationId,
				rows.map((row) => row.id)
			)
		);

	return rows.map((row) => ({
		...row,
		translations: scopes
			.filter((scope) => scope.certificationId === row.id)
			.map((scope) => ({ locale: scope.locale, scope: scope.scope }))
	}));
}

export async function getCertificationForAdmin(
	db: Db,
	id: string
): Promise<AdminCertification | null> {
	return (await listCertificationsForAdmin(db)).find((row) => row.id === id) ?? null;
}

/**
 * A new certification goes last unless told otherwise: at position 0 it would
 * sort among the first rows by slug, a place nobody chose. Two creates at once
 * can share a position, which the slug then orders.
 */
export async function createCertification(
	db: Db,
	input: {
		slug: string;
		framework: string;
		issuer: string | null;
		validFrom: Date | null;
		validUntil: Date | null;
		certificateDocumentId: string | null;
		position?: number;
	}
): Promise<string> {
	const [row] = await db
		.insert(certification)
		.values({
			...input,
			position:
				input.position ??
				sql`(SELECT coalesce(max(${certification.position}) + 1, 0) FROM ${certification})`
		})
		.returning({ id: certification.id });

	if (!row) throw new Error('failed to insert certification');
	return row.id;
}

export async function updateCertification(
	db: Db,
	id: string,
	input: Partial<{
		slug: string;
		framework: string;
		issuer: string | null;
		validFrom: Date | null;
		validUntil: Date | null;
		certificateDocumentId: string | null;
		published: boolean;
	}>
): Promise<boolean> {
	const changed = await db
		.update(certification)
		.set({ ...input, updatedAt: new Date() })
		.where(eq(certification.id, id))
		.returning({ id: certification.id });
	return changed.length > 0;
}

/**
 * Writes `position = index` for each id. It does not touch `updatedAt`: the
 * order is the list's, not a change to any one certification, so an editor
 * open on one of them is not made stale by somebody dragging the list.
 */
export async function reorderCertifications(db: Db, ids: readonly string[]): Promise<void> {
	for (const [position, id] of ids.entries()) {
		await db.update(certification).set({ position }).where(eq(certification.id, id));
	}
}

export async function deleteCertification(db: Db, id: string): Promise<boolean> {
	const gone = await db
		.delete(certification)
		.where(eq(certification.id, id))
		.returning({ id: certification.id });
	return gone.length > 0;
}

export async function setCertificationTranslation(
	db: Db,
	certificationId: string,
	locale: string,
	values: { scope: string }
): Promise<void> {
	await db
		.insert(certificationTranslation)
		.values({ certificationId, locale, ...values })
		.onConflictDoUpdate({
			target: [certificationTranslation.certificationId, certificationTranslation.locale],
			set: values
		});
}
