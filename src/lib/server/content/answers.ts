import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { type AnswerState, answerState } from '../../answers/state';
import { DEFAULT_REVIEW_INTERVAL_DAYS, type AnswerTier } from '../../content-types';
import { pickTranslation } from '../../i18n/locale';
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import type { Db } from '../db';
import {
	answer,
	answerCategory,
	answerCategoryTranslation,
	answerOutcome,
	answerReference,
	answerTranslation,
	certification,
	control,
	document,
	staffUser
} from '../db/schema';

export interface PublicAnswer {
	id: string;
	slug: string;
	question: string;
	answer: string;
	translationLocale: string;
	isTranslationFallback: boolean;
}

export interface PublicAnswerGroup {
	slug: string;
	name: string;
	isFallback: boolean;
	answers: PublicAnswer[];
}

/**
 * What the portal shows; exported for search, presence and last-updated,
 * which must agree with the list. Published on the public tier: an answer on a
 * gated tier is published for those granted it, never for the public page.
 */
export function publicAnswer() {
	return and(eq(answer.published, true), eq(answer.tier, 'public'));
}

export async function listPublicAnswers(
	db: Db,
	opts: { locale: string; defaultLocale: string }
): Promise<PublicAnswerGroup[]> {
	const rows = await db
		.select({
			id: answer.id,
			slug: answer.slug,
			categoryId: answer.categoryId,
			categorySlug: answerCategory.slug
		})
		.from(answer)
		.innerJoin(answerCategory, eq(answerCategory.id, answer.categoryId))
		.where(publicAnswer())
		.orderBy(
			asc(answerCategory.position),
			asc(answerCategory.slug),
			asc(answer.position),
			asc(answer.slug)
		);

	if (rows.length === 0) return [];

	const categoryIds = [...new Set(rows.map((row) => row.categoryId))];
	const [names, translations] = await Promise.all([
		db
			.select()
			.from(answerCategoryTranslation)
			.where(inArray(answerCategoryTranslation.categoryId, categoryIds)),
		db
			.select()
			.from(answerTranslation)
			.where(
				inArray(
					answerTranslation.answerId,
					rows.map((row) => row.id)
				)
			)
	]);
	const namesByCategory = groupByKey(names, (row) => row.categoryId);
	const slugByCategory = new Map(rows.map((row) => [row.categoryId, row.categorySlug]));
	const translationsByAnswer = groupByKey(translations, (row) => row.answerId);

	const groups: PublicAnswerGroup[] = [];

	for (const categoryId of categoryIds) {
		// A category with no name in any locale has no heading to stand under;
		// its answers are not shown rather than shown under a slug.
		const name = pickTranslation(
			(namesByCategory.get(categoryId) ?? []).map((row) => ({
				locale: row.locale,
				value: row.name
			})),
			opts.locale,
			opts.defaultLocale
		);
		if (!name) continue;

		const group: PublicAnswerGroup = {
			slug: slugByCategory.get(categoryId)!,
			name: name.value,
			isFallback: name.isFallback,
			answers: []
		};

		for (const row of rows.filter((candidate) => candidate.categoryId === categoryId)) {
			const mine = translationsByAnswer.get(row.id) ?? [];

			const question = pickTranslation(
				mine.map((item) => ({ locale: item.locale, value: item.question })),
				opts.locale,
				opts.defaultLocale
			);
			if (!question) continue;

			const body = pickTranslation(
				mine.map((item) => ({ locale: item.locale, value: item.answer })),
				opts.locale,
				opts.defaultLocale
			);
			if (!body) continue;

			group.answers.push({
				id: row.id,
				slug: row.slug,
				question: question.value,
				answer: body.value,
				translationLocale: question.locale,
				isTranslationFallback: question.isFallback
			});
		}

		if (group.answers.length > 0) groups.push(group);
	}

	return groups;
}

export interface AdminAnswer {
	id: string;
	slug: string;
	categoryId: string;
	published: boolean;
	tier: AnswerTier;
	position: number;
	ownerStaffId: string | null;
	/** Null is the default interval (`DEFAULT_REVIEW_INTERVAL_DAYS`). */
	reviewIntervalDays: number | null;
	reviewedAt: Date | null;
	autoSendApprovedAt: Date | null;
	state: AnswerState;
	translations: { locale: string; question: string; answer: string }[];
	questions: Record<string, string>;
	/** What an operation's `expectedUpdatedAt` is compared with. */
	updatedAt: Date;
}

/**
 * How many of each answer's references still point at something: a control, a
 * document or a certification that has been deleted leaves its row behind
 * (`target_id` is no foreign key, there being three target tables), and a
 * dangling row is not a citation. Answers with none are absent from the map.
 */
export async function countAnswerReferences(
	db: Db,
	answerIds: string[]
): Promise<Map<string, number>> {
	if (answerIds.length === 0) return new Map();
	const rows = await db
		.select({ answerId: answerReference.answerId, count: sql<number>`count(*)::int` })
		.from(answerReference)
		.where(
			and(
				inArray(answerReference.answerId, answerIds),
				sql`(
					(${answerReference.kind} = 'control' AND EXISTS (SELECT 1 FROM ${control} WHERE ${control.id} = ${answerReference.targetId}))
					OR (${answerReference.kind} = 'document' AND EXISTS (SELECT 1 FROM ${document} WHERE ${document.id} = ${answerReference.targetId}))
					OR (${answerReference.kind} = 'certification' AND EXISTS (SELECT 1 FROM ${certification} WHERE ${certification.id} = ${answerReference.targetId}))
				)`
			)
		)
		.groupBy(answerReference.answerId);
	return new Map(rows.map((row) => [row.answerId, row.count]));
}

/**
 * Outcome counts per answer. A buyer's own agent is never counted
 * (`buyer_agent`): acceptance measures what this organisation's people and
 * agents did with the answer, not what a counterparty's did.
 */
async function countAnswerOutcomes(db: Db, answerIds: string[]) {
	const rows = await db
		.select({
			answerId: answerOutcome.answerId,
			outcome: answerOutcome.outcome,
			count: sql<number>`count(*)::int`
		})
		.from(answerOutcome)
		.where(and(inArray(answerOutcome.answerId, answerIds), ne(answerOutcome.source, 'buyer_agent')))
		.groupBy(answerOutcome.answerId, answerOutcome.outcome);
	const counts = new Map<string, Record<string, number>>();
	for (const row of rows) {
		counts.set(row.answerId, { ...counts.get(row.answerId), [row.outcome]: row.count });
	}
	return counts;
}

export async function listAnswersForAdmin(db: Db, now = new Date()): Promise<AdminAnswer[]> {
	const rows = await db
		.select({ answer })
		.from(answer)
		.innerJoin(answerCategory, eq(answerCategory.id, answer.categoryId))
		.orderBy(
			asc(answerCategory.position),
			asc(answerCategory.slug),
			asc(answer.position),
			asc(answer.slug)
		);
	if (rows.length === 0) return [];

	const translations = await db
		.select()
		.from(answerTranslation)
		.where(
			inArray(
				answerTranslation.answerId,
				rows.map(({ answer: row }) => row.id)
			)
		);
	const byAnswer = groupByKey(translations, (row) => row.answerId);
	const ids = rows.map(({ answer: row }) => row.id);
	const [outcomes, references] = await Promise.all([
		countAnswerOutcomes(db, ids),
		countAnswerReferences(db, ids)
	]);
	const { defaultLocale } = getConfig();

	return rows.map(({ answer: row }) => {
		const mine = byAnswer.get(row.id) ?? [];
		const seen = outcomes.get(row.id) ?? {};
		// The answer's length in the default locale; an answer not yet written in
		// it is measured by its longest translation, so it is not called thin for
		// a missing locale alone.
		const text =
			mine.find((item) => item.locale === defaultLocale)?.answer.length ??
			Math.max(0, ...mine.map((item) => item.answer.length));
		return {
			id: row.id,
			slug: row.slug,
			categoryId: row.categoryId,
			published: row.published,
			tier: row.tier as AnswerTier,
			position: row.position,
			ownerStaffId: row.ownerStaffId,
			reviewIntervalDays: row.reviewIntervalDays,
			reviewedAt: row.reviewedAt,
			autoSendApprovedAt: row.autoSendApprovedAt,
			state: answerState({
				accepted: seen.accepted ?? 0,
				edited: seen.edited ?? 0,
				rejectedAnswer: seen.rejected_answer ?? 0,
				reviewedAt: row.reviewedAt,
				reviewIntervalDays: row.reviewIntervalDays ?? DEFAULT_REVIEW_INTERVAL_DAYS,
				answerLength: text,
				references: references.get(row.id) ?? 0,
				published: row.published,
				autoSendApprovedAt: row.autoSendApprovedAt,
				now
			}),
			translations: mine.map((item) => ({
				locale: item.locale,
				question: item.question,
				answer: item.answer
			})),
			questions: Object.fromEntries(mine.map((item) => [item.locale, item.question])),
			updatedAt: row.updatedAt
		};
	});
}

/**
 * The people an answer may be given to: everyone who can sign in, plus the
 * current owner even once disabled, so the select can still show who it is.
 */
export async function listAnswerOwners(
	db: Db,
	currentOwnerId: string | null = null
): Promise<{ id: string; name: string }[]> {
	const rows = await db
		.select({ id: staffUser.id, name: staffUser.name, disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.orderBy(asc(staffUser.name));
	return rows
		.filter((row) => !row.disabledAt || row.id === currentOwnerId)
		.map(({ id, name }) => ({ id, name }));
}

export async function getAnswerForAdmin(db: Db, id: string): Promise<AdminAnswer | null> {
	return (await listAnswersForAdmin(db)).find((row) => row.id === id) ?? null;
}

export async function createAnswer(
	db: Db,
	input: {
		slug: string;
		categoryId: string;
		published?: boolean;
		tier?: AnswerTier;
		position?: number;
	}
): Promise<string> {
	const [row] = await db
		.insert(answer)
		.values({
			slug: input.slug,
			categoryId: input.categoryId,
			published: input.published ?? false,
			tier: input.tier ?? 'request',
			position: input.position ?? 0
		})
		.returning({ id: answer.id });

	if (!row) throw new Error('failed to insert answer');
	return row.id;
}

export async function updateAnswer(
	db: Db,
	id: string,
	input: Partial<{
		slug: string;
		categoryId: string;
		published: boolean;
		tier: AnswerTier;
		position: number;
		ownerStaffId: string | null;
		reviewIntervalDays: number | null;
		reviewedAt: Date;
		reviewedByStaffId: string | null;
		autoSendApprovedAt: Date | null;
		autoSendApprovedByStaffId: string | null;
	}>
): Promise<boolean> {
	const changed = await db
		.update(answer)
		.set({ ...input, updatedAt: new Date() })
		.where(eq(answer.id, id))
		.returning({ id: answer.id });
	return changed.length > 0;
}

export async function deleteAnswer(db: Db, id: string): Promise<boolean> {
	const gone = await db.delete(answer).where(eq(answer.id, id)).returning({ id: answer.id });
	return gone.length > 0;
}

export async function setAnswerTranslation(
	db: Db,
	answerId: string,
	locale: string,
	values: { question: string; answer: string }
): Promise<void> {
	await db
		.insert(answerTranslation)
		.values({ answerId, locale, ...values })
		.onConflictDoUpdate({
			target: [answerTranslation.answerId, answerTranslation.locale],
			set: values
		});
}
