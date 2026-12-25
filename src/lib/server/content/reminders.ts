import { and, inArray, isNull, lt, sql } from 'drizzle-orm';
import { nameOf } from '../../admin/names';
import { EXPIRY_REMINDER_DAYS, utcDay } from '../../format';
import { languageName, localizePath } from '../../i18n/locale';
import type { AppPath } from '../../page-path';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import {
	certification,
	control,
	document,
	documentFile,
	expiryReminder,
	reviewReminder,
	staffUser,
	subprocessor
} from '../db/schema';
import { enqueueEmail } from '../mail/queue';
import type { MailAttentionItem } from '../mail/templates';
import { expiringItemPath, listExpiringContent, type ExpiringItem } from './expiry';
import { dueReviewPath, listDueReviews } from './reviews';

interface Options {
	locales: readonly string[];
	defaultLocale: string;
	baseUrl: string;
	now?: Date;
}

interface Reminder {
	ownerId: string | null;
	path: AppPath;
	line: Omit<MailAttentionItem, 'url'>;
}

const DAY_MS = 86_400_000;
const SYSTEM = { type: 'system', id: null } as const;

/** The nearest one passed: an item found late is reminded of once, not once per missed threshold. */
function daysBeforeEnd({ validity, validUntil }: ExpiringItem, now: Date): number {
	if (validity === 'expired') return 0;
	const remaining = (validUntil.getTime() - now.getTime()) / DAY_MS;
	return Math.min(...EXPIRY_REMINDER_DAYS.filter((days) => remaining <= days));
}

async function expiryReminders(tx: Db, now: Date, options: Options): Promise<Reminder[]> {
	const { defaultLocale } = options;
	const due = (await listExpiringContent(tx, { ...options, now })).map((item) => ({
		...item,
		daysBefore: daysBeforeEnd(item, now)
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
	if (due.length === 0) return [];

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

	const reminders: Reminder[] = [];
	for (const item of due.filter(({ subjectId }) => fresh.has(subjectId))) {
		const { slug, daysBefore } = item;
		const name = nameOf(item.names, defaultLocale, defaultLocale) ?? slug;
		const validUntil = utcDay(item.validUntil);
		if (item.file) {
			await recordEvent(tx, {
				action: `document.${item.validity}`,
				actor: SYSTEM,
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
				actor: SYSTEM,
				subjectType: 'certification',
				subjectId: item.subjectId,
				meta: { name, slug, validUntil, daysBefore }
			});
		}
		reminders.push({
			ownerId: item.owner?.id ?? null,
			path: expiringItemPath(item),
			line: {
				title: item.file ? `${name} (${languageName(item.file.locale, defaultLocale)})` : name,
				kind: item.validity,
				date: validUntil
			}
		});
	}
	return reminders;
}

async function reviewReminders(tx: Db, now: Date, options: Options): Promise<Reminder[]> {
	const { defaultLocale } = options;
	const due = (await listDueReviews(tx, { defaultLocale, now })).map((item) => ({
		...item,
		overdue: item.freshness !== 'due'
	}));

	// Kept until the next review, or hiding an item for a while would repeat the reminder. `due_at`
	// holds milliseconds, `created_at` microseconds.
	await tx.delete(reviewReminder).where(
		and(
			...[certification, document, control, subprocessor].map(
				(table) => sql`NOT EXISTS (
					SELECT 1 FROM ${table}
					WHERE ${table.id} = ${reviewReminder.subjectId}
						AND date_trunc('milliseconds', coalesce(${table.reviewedAt}, ${table.createdAt})) <= ${reviewReminder.dueAt}
				)`
			)
		)
	);
	if (due.length === 0) return [];

	const claimed = await tx
		.insert(reviewReminder)
		.values(
			due.map(({ subjectType, subjectId, dueAt, overdue }) => ({
				subjectType,
				subjectId,
				dueAt,
				overdue
			}))
		)
		.onConflictDoNothing()
		.returning({ subjectId: reviewReminder.subjectId });
	const fresh = new Set(claimed.map((row) => row.subjectId));

	const reminders: Reminder[] = [];
	for (const item of due.filter(({ subjectId }) => fresh.has(subjectId))) {
		const { slug, overdue, subjectType, subjectId } = item;
		const name = nameOf(item.names, defaultLocale, defaultLocale) ?? slug;
		const dueOn = item.reviewedAt ? utcDay(item.dueAt) : null;
		await recordEvent(tx, {
			action: `${subjectType}.review_due`,
			actor: SYSTEM,
			subjectType,
			subjectId,
			meta: { name, slug, dueOn, overdue }
		});
		reminders.push({
			ownerId: item.owner?.id ?? null,
			path: dueReviewPath(item),
			line: {
				title: name,
				kind: dueOn === null ? 'never_reviewed' : overdue ? 'review_overdue' : 'review_due',
				...(dueOn && { date: dueOn })
			}
		});
	}
	return reminders;
}

export async function sendContentReminders(
	db: Db,
	options: Options
): Promise<{ reminded: number }> {
	const now = options.now ?? new Date();
	const link = (path: AppPath) => `${options.baseUrl}${localizePath(path, options.defaultLocale)}`;

	return db.transaction(async (tx) => {
		const reminders = [
			...(await expiryReminders(tx, now, options)),
			...(await reviewReminders(tx, now, options))
		];
		if (reminders.length === 0) return { reminded: 0 };

		// A contributor cannot open the editor the mail links to.
		const staff = await tx
			.select({ id: staffUser.id, email: staffUser.email, role: staffUser.role })
			.from(staffUser)
			.where(and(isNull(staffUser.disabledAt), inArray(staffUser.role, ['admin', 'approver'])));
		const admins = staff.filter((person) => person.role === 'admin');
		const mails = new Map<string, MailAttentionItem[]>();

		for (const { ownerId, path, line } of reminders) {
			const owner = staff.find((person) => person.id === ownerId);
			for (const { email } of owner ? [owner] : admins) {
				mails.set(email, [...(mails.get(email) ?? []), { ...line, url: link(path) }]);
			}
		}

		for (const [to, items] of mails) {
			await enqueueEmail(tx, {
				to,
				template: 'staff_content_attention',
				locale: options.defaultLocale,
				payload: { items, url: link('/admin/attention') }
			});
		}
		return { reminded: reminders.length };
	});
}
