import { and, eq, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import { nameOf } from '../../admin/names';
import { EXPIRING_SOON_DAYS, EXPIRY_REMINDER_DAYS, fileValidity, utcDay } from '../../format';
import { languageName, localizePath } from '../../i18n/locale';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import { publishedCertification } from './certifications';
import { publishedDocument } from './documents';
import {
	certification,
	document,
	documentFile,
	documentTranslation,
	expiryReminder,
	staffUser
} from '../db/schema';
import { enqueueEmail } from '../mail/queue';
import type { MailExpiryItem } from '../mail/templates';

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

export const expiringItemPath = (item: Pick<ExpiringItem, 'subjectType' | 'itemId'>) =>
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
				names: sql<Record<string, string> | null>`(
					SELECT jsonb_object_agg(${documentTranslation.locale}, ${documentTranslation.title})
					FROM ${documentTranslation}
					WHERE ${documentTranslation.documentId} = ${document.id}
				)`,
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

/** The nearest one passed: an item found late is reminded of once, not once per missed threshold. */
function reminderDue({ validity, validUntil }: ExpiringItem, now: Date): number {
	if (validity === 'expired') return 0;
	const remaining = (validUntil.getTime() - now.getTime()) / DAY_MS;
	return Math.min(...EXPIRY_REMINDER_DAYS.filter((days) => remaining <= days));
}

export async function sendContentExpiryReminders(
	db: Db,
	options: { locales: readonly string[]; defaultLocale: string; baseUrl: string; now?: Date }
): Promise<{ reminded: number }> {
	const now = options.now ?? new Date();
	const { defaultLocale } = options;

	return db.transaction(async (tx) => {
		const due = (await listExpiringContent(tx, { ...options, now })).map((item) => ({
			...item,
			daysBefore: reminderDue(item, now)
		}));

		// Kept for an unpublished item, or publishing it again would repeat the reminder. A Date holds
		// milliseconds, the item's own column microseconds.
		await tx.delete(expiryReminder).where(
			and(
				lt(expiryReminder.validUntil, now),
				sql`NOT EXISTS (
					SELECT 1 FROM ${certification}
					WHERE ${certification.id} = ${expiryReminder.subjectId}
						AND date_trunc('milliseconds', ${certification.validUntil}) = ${expiryReminder.validUntil}
				)`,
				sql`NOT EXISTS (
					SELECT 1 FROM ${documentFile}
					WHERE ${documentFile.id} = ${expiryReminder.subjectId}
						AND date_trunc('milliseconds', ${documentFile.validUntil}) = ${expiryReminder.validUntil}
				)`
			)
		);
		if (due.length === 0) return { reminded: 0 };

		const claimed = await tx
			.insert(expiryReminder)
			.values(
				due.map(({ subjectType, subjectId, validUntil, daysBefore }) => ({
					subjectType,
					subjectId,
					validUntil,
					daysBefore
				}))
			)
			.onConflictDoNothing()
			.returning({ subjectId: expiryReminder.subjectId });
		const fresh = new Set(claimed.map((row) => row.subjectId));
		const items = due.filter((item) => fresh.has(item.subjectId));
		if (items.length === 0) return { reminded: 0 };

		// A contributor cannot open the editor the mail links to.
		const staff = await tx
			.select({ id: staffUser.id, email: staffUser.email, role: staffUser.role })
			.from(staffUser)
			.where(and(isNull(staffUser.disabledAt), inArray(staffUser.role, ['admin', 'approver'])));
		const admins = staff.filter((person) => person.role === 'admin');
		const mails = new Map<string, MailExpiryItem[]>();

		for (const item of items) {
			const name = nameOf(item.names, defaultLocale, defaultLocale) ?? item.slug;
			const validUntil = utcDay(item.validUntil);
			const { slug, daysBefore } = item;
			const system = { type: 'system', id: null } as const;
			if (item.file) {
				await recordEvent(tx, {
					action: `document.${item.validity}`,
					actor: system,
					subjectType: 'document_file',
					subjectId: item.subjectId,
					meta: {
						name,
						slug,
						validUntil,
						daysBefore,
						documentId: item.itemId,
						locale: item.file.locale,
						version: item.file.version
					}
				});
			} else {
				await recordEvent(tx, {
					action: `certification.${item.validity}`,
					actor: system,
					subjectType: 'certification',
					subjectId: item.subjectId,
					meta: { name, slug, validUntil, daysBefore }
				});
			}

			const owner = staff.find((person) => person.id === item.owner?.id);
			const line = {
				title: item.file ? `${name} (${languageName(item.file.locale, defaultLocale)})` : name,
				url: `${options.baseUrl}${localizePath(expiringItemPath(item), defaultLocale)}`,
				validUntil,
				expired: item.validity === 'expired'
			};
			for (const { email } of owner ? [owner] : admins) {
				mails.set(email, [...(mails.get(email) ?? []), line]);
			}
		}

		for (const [to, lines] of mails) {
			await enqueueEmail(tx, {
				to,
				template: 'staff_content_expiring',
				locale: defaultLocale,
				payload: {
					items: lines,
					url: `${options.baseUrl}${localizePath('/admin/attention', defaultLocale)}`
				}
			});
		}
		return { reminded: items.length };
	});
}
