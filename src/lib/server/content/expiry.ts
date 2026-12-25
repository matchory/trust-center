import { and, eq, inArray, lte } from 'drizzle-orm';
import { EXPIRING_SOON_DAYS, fileValidity } from '../../format';
import type { AppPath } from '../../page-path';
import type { Db } from '../db';
import { publishedCertification } from './certifications';
import { publishedDocument } from './documents';
import {
	certification,
	document,
	documentFile,
	documentTranslation,
	staffUser
} from '../db/schema';
import { translatedNames } from './translated';

const DAY_MS = 86_400_000;

export interface ExpiringItem {
	subjectType: 'certification' | 'document_file';
	subjectId: string;
	/** The certification's or the document's, which the editor opens by. */
	itemId: string;
	slug: string;
	names: Record<string, string>;
	file: { locale: string; version: number } | null;
	validUntil: Date;
	validity: 'expiring' | 'expired';
	owner: { id: string; name: string } | null;
}

export const expiringItemPath = (item: Pick<ExpiringItem, 'subjectType' | 'itemId'>): AppPath =>
	`/admin/${item.subjectType === 'certification' ? 'certifications' : 'documents'}/${item.itemId}`;

/** What visitors can see that has expired or soon will, the earliest end first. */
export async function listExpiringContent(
	db: Db,
	options: { locales: readonly string[]; defaultLocale: string; now?: Date }
): Promise<ExpiringItem[]> {
	const now = options.now ?? new Date();
	const horizon = new Date(now.getTime() + EXPIRING_SOON_DAYS * DAY_MS);
	const owner = { ownerId: staffUser.id, ownerName: staffUser.name };

	const [certifications, files] = await Promise.all([
		db
			.select({
				id: certification.id,
				slug: certification.slug,
				framework: certification.framework,
				validFrom: certification.validFrom,
				validUntil: certification.validUntil,
				...owner
			})
			.from(certification)
			.leftJoin(staffUser, eq(staffUser.id, certification.ownerStaffId))
			.where(and(publishedCertification(), lte(certification.validUntil, horizon))),
		db
			.select({
				id: documentFile.id,
				documentId: document.id,
				slug: document.slug,
				names: translatedNames(
					documentTranslation.documentId,
					documentTranslation.title,
					document.id
				),
				locale: documentFile.locale,
				version: documentFile.version,
				validFrom: documentFile.validFrom,
				validUntil: documentFile.validUntil,
				...owner
			})
			.from(documentFile)
			.innerJoin(document, eq(document.id, documentFile.documentId))
			.leftJoin(staffUser, eq(staffUser.id, document.ownerStaffId))
			.where(
				and(
					publishedDocument(),
					documentFile.isCurrent,
					inArray(documentFile.locale, [...options.locales]),
					lte(documentFile.validUntil, horizon)
				)
			)
	]);

	const rows = [
		...certifications.map((row) => ({
			...row,
			subjectType: 'certification' as const,
			itemId: row.id,
			names: { [options.defaultLocale]: row.framework },
			file: null
		})),
		...files.map((row) => ({
			...row,
			subjectType: 'document_file' as const,
			itemId: row.documentId,
			names: row.names ?? {},
			file: { locale: row.locale, version: row.version }
		}))
	];

	return rows
		.flatMap((row): ExpiringItem[] => {
			const validity = fileValidity(row, now);
			if (validity !== 'expiring' && validity !== 'expired') return [];
			return [
				{
					subjectType: row.subjectType,
					subjectId: row.id,
					itemId: row.itemId,
					slug: row.slug,
					names: row.names,
					file: row.file,
					validUntil: row.validUntil!,
					validity,
					owner: row.ownerId ? { id: row.ownerId, name: row.ownerName! } : null
				}
			];
		})
		.sort(
			(a, b) =>
				a.validUntil.getTime() - b.validUntil.getTime() || (a.subjectId < b.subjectId ? -1 : 1)
		);
}
