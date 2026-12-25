import { and, eq, gt, isNotNull, isNull, or, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { reviewFreshness, type Freshness } from '../../answers/state';
import type { AppPath } from '../../page-path';
import type { Db } from '../db';
import {
	certification,
	control,
	controlTranslation,
	document,
	documentTranslation,
	staffUser,
	subprocessor
} from '../db/schema';
import { publishedCertification } from './certifications';
import { publishedControl } from './controls';
import { publishedDocument } from './documents';
import { publishedSubprocessor } from './subprocessors';
import { translatedNames } from './translated';

const DAY_MS = 86_400_000;

export interface DueReview {
	subjectType: 'certification' | 'document' | 'control' | 'subprocessor';
	subjectId: string;
	slug: string;
	names: Record<string, string>;
	freshness: Exclude<Freshness, 'fresh'>;
	reviewedAt: Date | null;
	/** An item never reviewed has been due since it was created. */
	dueAt: Date;
	owner: { id: string; name: string } | null;
}

const EDITOR = {
	certification: 'certifications',
	document: 'documents',
	control: 'controls',
	subprocessor: 'subprocessors'
} as const;

export const dueReviewPath = (item: Pick<DueReview, 'subjectType' | 'subjectId'>): AppPath =>
	`/admin/${EDITOR[item.subjectType]}/${item.subjectId}`;

/** Published items whose review is due or overdue, the longest due first. */
export async function listDueReviews(
	db: Db,
	options: { defaultLocale: string; now?: Date }
): Promise<DueReview[]> {
	const now = options.now ?? new Date();

	const read = async (
		subjectType: DueReview['subjectType'],
		table: typeof certification | typeof document | typeof control | typeof subprocessor,
		name: PgColumn | SQL<Record<string, string> | null>,
		published: SQL | undefined
	) => {
		const rows = await db
			.select({
				subjectId: table.id,
				slug: table.slug,
				name,
				reviewedAt: table.reviewedAt,
				reviewIntervalDays: table.reviewIntervalDays,
				createdAt: table.createdAt,
				ownerId: staffUser.id,
				ownerName: staffUser.name
			})
			.from(table)
			.leftJoin(staffUser, eq(staffUser.id, table.ownerStaffId))
			.where(and(published, isNotNull(table.reviewIntervalDays)));

		return rows.flatMap((row): DueReview[] => {
			const interval = row.reviewIntervalDays!;
			const freshness = reviewFreshness(row.reviewedAt, interval, now);
			if (freshness === 'fresh') return [];
			const stored = row.name as string | Record<string, string> | null;
			return [
				{
					subjectType,
					subjectId: row.subjectId,
					slug: row.slug,
					names: typeof stored === 'string' ? { [options.defaultLocale]: stored } : (stored ?? {}),
					freshness,
					reviewedAt: row.reviewedAt,
					dueAt: row.reviewedAt
						? new Date(row.reviewedAt.getTime() + interval * DAY_MS)
						: row.createdAt,
					owner: row.ownerId ? { id: row.ownerId, name: row.ownerName! } : null
				}
			];
		});
	};

	const lists = await Promise.all([
		read('certification', certification, certification.framework, publishedCertification()),
		read(
			'document',
			document,
			translatedNames(documentTranslation.documentId, documentTranslation.title, document.id),
			publishedDocument()
		),
		read(
			'control',
			control,
			translatedNames(controlTranslation.controlId, controlTranslation.title, control.id),
			publishedControl()
		),
		read(
			'subprocessor',
			subprocessor,
			subprocessor.name,
			and(publishedSubprocessor(), or(isNull(subprocessor.endedAt), gt(subprocessor.endedAt, now)))
		)
	]);

	return lists
		.flat()
		.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || (a.subjectId < b.subjectId ? -1 : 1));
}
