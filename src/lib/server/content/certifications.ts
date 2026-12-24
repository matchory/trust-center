import { and, asc, eq, inArray } from 'drizzle-orm';
import { pickTranslation } from '../../i18n/locale';
import type { Db } from '../db';
import { contentDate } from './content-date';
import { certification, certificationTranslation, document, documentFile } from '../db/schema';
import { publishedDocument } from './documents';
import { lastPosition, writeOrder } from './positions';
import { hasTranslation } from './translated';
import type { PublicCertification } from '../../portal/stand';

export function publishedCertification() {
	return eq(certification.published, true);
}

export async function hasPublicCertification(
	db: Db,
	opts: { locale: string; defaultLocale: string }
): Promise<boolean> {
	const [row] = await db
		.select({ id: certification.id })
		.from(certification)
		.where(
			and(
				publishedCertification(),
				hasTranslation(certificationTranslation.certificationId, certification.id, [
					opts.locale,
					opts.defaultLocale
				])
			)
		)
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
							// Only a public document: otherwise the badge offers a download the portal refuses.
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
	ownerStaffId: string | null;
	reviewIntervalDays: number | null;
	reviewedAt: Date | null;
	published: boolean;
	position: number;
	updatedAt: Date;
	translations: { locale: string; scope: string }[];
}

export async function listCertificationsForAdmin(
	db: Db,
	only: { id?: string } = {}
): Promise<AdminCertification[]> {
	const rows = await db
		.select()
		.from(certification)
		.where(only.id ? eq(certification.id, only.id) : undefined)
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
	return (await listCertificationsForAdmin(db, { id }))[0] ?? null;
}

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
		.values({ ...input, position: input.position ?? lastPosition(certification.position) })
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
		ownerStaffId: string | null;
		reviewIntervalDays: number | null;
		reviewedAt: Date;
		reviewedByStaffId: string;
		published: boolean;
	}>
): Promise<boolean> {
	const now = new Date();
	const changed = await db
		.update(certification)
		.set({
			...input,
			updatedAt: now,
			contentChangedAt: contentDate(certification.contentChangedAt, now, [
				[certification.slug, input.slug],
				[certification.framework, input.framework],
				[certification.issuer, input.issuer],
				[certification.validFrom, input.validFrom],
				[certification.validUntil, input.validUntil],
				[certification.certificateDocumentId, input.certificateDocumentId],
				[certification.published, input.published]
			])
		})
		.where(eq(certification.id, id))
		.returning({ id: certification.id });
	return changed.length > 0;
}

export async function touchCertification(db: Db, id: string): Promise<void> {
	const now = new Date();
	await db
		.update(certification)
		.set({ updatedAt: now, contentChangedAt: now })
		.where(eq(certification.id, id));
}

/** The caller holds a lock on every row. */
export const reorderCertifications = (db: Db, ids: readonly string[]) =>
	writeOrder(db, certification, ids);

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
