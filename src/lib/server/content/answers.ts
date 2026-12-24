import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { normalizeQuestion } from '../../answers/normalize';
import { type AnswerState, answerState } from '../../answers/state';
import { nameOf } from '../../admin/names';
import {
	DEFAULT_REVIEW_INTERVAL_DAYS,
	type AnswerReferenceKind,
	type AnswerTier,
	type Framework,
	type GatedTier
} from '../../content-types';
import { pickTranslation } from '../../i18n/locale';
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import type { Db } from '../db';
import { toLf } from '../http/read-form';
import {
	answer,
	answerCategory,
	answerCategoryTranslation,
	answerFrameworkRef,
	answerOutcome,
	answerReference,
	answerTranslation,
	answerVariant,
	certification,
	control,
	controlTranslation,
	document,
	documentTranslation,
	staffUser
} from '../db/schema';
import { lastPosition, positionAfterMove, writeOrder } from './positions';

export interface PublicAnswer {
	id: string;
	slug: string;
	tier: AnswerTier;
	question: string;
	answer: string;
	translationLocale: string;
	isTranslationFallback: boolean;
}

export interface PublicAnswerGroup {
	slug: string;
	name: string;
	nameLocale: string;
	isFallback: boolean;
	answers: PublicAnswer[];
}

export function publicAnswer() {
	return and(eq(answer.published, true), eq(answer.tier, 'public'));
}

/** `tiers` are the ones a grant opened: nothing else may decide them. */
export function restrictedAnswer(tiers: readonly GatedTier[]) {
	return and(eq(answer.published, true), inArray(answer.tier, [...tiers]));
}

interface AnswerLocales {
	locale: string;
	defaultLocale: string;
}

export const listPublicAnswers = (db: Db, opts: AnswerLocales) =>
	listAnswers(db, publicAnswer(), opts);

export const listRestrictedAnswers = (db: Db, tiers: readonly GatedTier[], opts: AnswerLocales) =>
	listAnswers(db, restrictedAnswer(tiers), opts);

async function listAnswers(
	db: Db,
	where: SQL | undefined,
	opts: AnswerLocales
): Promise<PublicAnswerGroup[]> {
	const rows = await db
		.select({
			id: answer.id,
			slug: answer.slug,
			tier: answer.tier,
			categoryId: answer.categoryId,
			categorySlug: answerCategory.slug
		})
		.from(answer)
		.innerJoin(answerCategory, eq(answerCategory.id, answer.categoryId))
		.where(where)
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
	const rowsByCategory = groupByKey(rows, (row) => row.categoryId);

	const groups: PublicAnswerGroup[] = [];

	for (const categoryId of categoryIds) {
		// Any locale's name before none: search and presence count these answers, so the page must show them.
		const named = (namesByCategory.get(categoryId) ?? []).map((row) => ({
			locale: row.locale,
			value: row.name
		}));
		const picked = pickTranslation(named, opts.locale, opts.defaultLocale);
		const [first] = picked
			? []
			: named.sort((a, b) => (a.locale < b.locale ? -1 : a.locale > b.locale ? 1 : 0));
		const name = picked ?? (first ? { ...first, isFallback: true } : null);
		if (!name) continue;

		const group: PublicAnswerGroup = {
			slug: slugByCategory.get(categoryId)!,
			name: name.value,
			nameLocale: name.locale,
			isFallback: name.isFallback,
			answers: []
		};

		for (const row of rowsByCategory.get(categoryId) ?? []) {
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
				tier: row.tier as AnswerTier,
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
	reviewIntervalDays: number | null;
	reviewedAt: Date | null;
	autoSendApprovedAt: Date | null;
	state: AnswerState;
	variants: { id: string; locale: string; question: string; source: string }[];
	references: { kind: AnswerReferenceKind; targetId: string; label: string }[];
	frameworkRefs: { framework: Framework; ref: string }[];
	translations: { locale: string; question: string; answer: string }[];
	questions: Record<string, string>;
	updatedAt: Date;
}

/** `target_id` has no foreign key, so a deleted target leaves its reference behind. */
function liveReference(): SQL {
	return sql`(
		(${answerReference.kind} = 'control' AND EXISTS (SELECT 1 FROM ${control} WHERE ${control.id} = ${answerReference.targetId}))
		OR (${answerReference.kind} = 'document' AND EXISTS (SELECT 1 FROM ${document} WHERE ${document.id} = ${answerReference.targetId}))
		OR (${answerReference.kind} = 'certification' AND EXISTS (SELECT 1 FROM ${certification} WHERE ${certification.id} = ${answerReference.targetId}))
	)`;
}

export async function countAnswerReferences(
	db: Db,
	answerIds: string[]
): Promise<Map<string, number>> {
	if (answerIds.length === 0) return new Map();
	const rows = await db
		.select({ answerId: answerReference.answerId, count: sql<number>`count(*)::int` })
		.from(answerReference)
		.where(and(inArray(answerReference.answerId, answerIds), liveReference()))
		.groupBy(answerReference.answerId);
	return new Map(rows.map((row) => [row.answerId, row.count]));
}

async function listAnswerReferences(
	db: Db,
	answerIds: string[],
	locale: string,
	defaultLocale: string
) {
	const rows = await db
		.select({
			answerId: answerReference.answerId,
			kind: answerReference.kind,
			targetId: answerReference.targetId
		})
		.from(answerReference)
		.where(and(inArray(answerReference.answerId, answerIds), liveReference()))
		.orderBy(asc(answerReference.kind), asc(answerReference.targetId));
	if (rows.length === 0) return [];
	const idsOf = (kind: string) =>
		rows.filter((row) => row.kind === kind).map((row) => row.targetId);
	const [controls, documents, certifications] = await Promise.all([
		db
			.select({
				id: controlTranslation.controlId,
				locale: controlTranslation.locale,
				name: controlTranslation.title
			})
			.from(controlTranslation)
			.where(inArray(controlTranslation.controlId, idsOf('control'))),
		db
			.select({
				id: documentTranslation.documentId,
				locale: documentTranslation.locale,
				name: documentTranslation.title
			})
			.from(documentTranslation)
			.where(inArray(documentTranslation.documentId, idsOf('document'))),
		db
			.select({
				id: certification.id,
				slug: certification.slug,
				framework: certification.framework
			})
			.from(certification)
			.where(inArray(certification.id, idsOf('certification')))
	]);
	const names = (translations: { id: string; locale: string; name: string }[]) => {
		const byId = groupByKey(translations, (row) => row.id);
		return (id: string) =>
			nameOf(
				Object.fromEntries((byId.get(id) ?? []).map((row) => [row.locale, row.name])),
				locale,
				defaultLocale
			);
	};
	const control_ = names(controls);
	const document_ = names(documents);
	const certificationNames = new Map(
		certifications.map((row) => [row.id, row.framework || row.slug])
	);
	return rows.map((row) => ({
		answerId: row.answerId,
		kind: row.kind as AnswerReferenceKind,
		targetId: row.targetId,
		label:
			(row.kind === 'control'
				? control_(row.targetId)
				: row.kind === 'document'
					? document_(row.targetId)
					: certificationNames.get(row.targetId)) ?? row.targetId
	}));
}

/** A buyer agent's outcomes are not counted: acceptance measures this organisation's own use. */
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

function stateOf(
	row: Pick<
		typeof answer.$inferSelect,
		'reviewedAt' | 'reviewIntervalDays' | 'published' | 'autoSendApprovedAt' | 'textChangedAt'
	>,
	seen: Record<string, number>,
	references: number,
	translations: { locale: string; answer: string }[],
	defaultLocale: string,
	now: Date
): AnswerState {
	const length =
		translations.find((item) => item.locale === defaultLocale)?.answer.length ??
		Math.max(0, ...translations.map((item) => item.answer.length));
	return answerState({
		accepted: seen.accepted ?? 0,
		edited: seen.edited ?? 0,
		rejectedAnswer: seen.rejected_answer ?? 0,
		reviewedAt: row.reviewedAt,
		reviewIntervalDays: row.reviewIntervalDays ?? DEFAULT_REVIEW_INTERVAL_DAYS,
		answerLength: length,
		references,
		published: row.published,
		autoSendApprovedAt: row.autoSendApprovedAt,
		textChangedAt: row.textChangedAt,
		now
	});
}

export async function answerStates(
	db: Db,
	answerIds: string[],
	defaultLocale: string,
	now = new Date()
): Promise<Map<string, AnswerState>> {
	if (answerIds.length === 0) return new Map();
	const [rows, translations, outcomes, references] = await Promise.all([
		db
			.select({
				id: answer.id,
				reviewedAt: answer.reviewedAt,
				reviewIntervalDays: answer.reviewIntervalDays,
				published: answer.published,
				autoSendApprovedAt: answer.autoSendApprovedAt,
				textChangedAt: answer.textChangedAt
			})
			.from(answer)
			.where(inArray(answer.id, answerIds)),
		db
			.select({
				answerId: answerTranslation.answerId,
				locale: answerTranslation.locale,
				answer: answerTranslation.answer
			})
			.from(answerTranslation)
			.where(inArray(answerTranslation.answerId, answerIds)),
		countAnswerOutcomes(db, answerIds),
		countAnswerReferences(db, answerIds)
	]);
	const byAnswer = groupByKey(translations, (row) => row.answerId);
	return new Map(
		rows.map((row) => [
			row.id,
			stateOf(
				row,
				outcomes.get(row.id) ?? {},
				references.get(row.id) ?? 0,
				byAnswer.get(row.id) ?? [],
				defaultLocale,
				now
			)
		])
	);
}

export async function listAnswersForAdmin(
	db: Db,
	now = new Date(),
	locale = getConfig().defaultLocale,
	ids?: readonly string[]
): Promise<AdminAnswer[]> {
	const rows = await db
		.select({ answer })
		.from(answer)
		.innerJoin(answerCategory, eq(answerCategory.id, answer.categoryId))
		.where(ids ? inArray(answer.id, ids) : undefined)
		.orderBy(
			asc(answerCategory.position),
			asc(answerCategory.slug),
			asc(answer.position),
			asc(answer.slug)
		);
	if (rows.length === 0) return [];

	const selected = rows.map(({ answer: row }) => row.id);
	const { defaultLocale } = getConfig();
	const [translations, outcomes, references, variants, frameworkRefs] = await Promise.all([
		db.select().from(answerTranslation).where(inArray(answerTranslation.answerId, selected)),
		countAnswerOutcomes(db, selected),
		listAnswerReferences(db, selected, locale, defaultLocale),
		db
			.select()
			.from(answerVariant)
			.where(inArray(answerVariant.answerId, selected))
			.orderBy(asc(answerVariant.createdAt), asc(answerVariant.id)),
		db
			.select()
			.from(answerFrameworkRef)
			.where(inArray(answerFrameworkRef.answerId, selected))
			.orderBy(asc(answerFrameworkRef.framework), asc(answerFrameworkRef.ref))
	]);
	const byAnswer = groupByKey(translations, (row) => row.answerId);
	const variantsByAnswer = groupByKey(variants, (row) => row.answerId);
	const referencesByAnswer = groupByKey(references, (row) => row.answerId);
	const frameworkRefsByAnswer = groupByKey(frameworkRefs, (row) => row.answerId);

	return rows.map(({ answer: row }) => {
		const mine = byAnswer.get(row.id) ?? [];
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
			state: stateOf(
				row,
				outcomes.get(row.id) ?? {},
				(referencesByAnswer.get(row.id) ?? []).length,
				mine,
				defaultLocale,
				now
			),
			variants: (variantsByAnswer.get(row.id) ?? []).map((item) => ({
				id: item.id,
				locale: item.locale,
				question: item.question,
				source: item.source
			})),
			references: (referencesByAnswer.get(row.id) ?? []).map(({ kind, targetId, label }) => ({
				kind,
				targetId,
				label
			})),
			frameworkRefs: (frameworkRefsByAnswer.get(row.id) ?? []).map((item) => ({
				framework: item.framework as Framework,
				ref: item.ref
			})),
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

export async function listAnswersNeedingAttention(
	db: Db,
	now = new Date()
): Promise<AdminAnswer[]> {
	const answers = await listAnswersForAdmin(db, now);
	return answers
		.sort(
			(a, b) =>
				b.state.attention - a.state.attention || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)
		)
		.slice(0, 50);
}

export async function listAnswerOwners(
	db: Db,
	currentOwnerId: string | null
): Promise<{ id: string; name: string }[]> {
	return db
		.select({ id: staffUser.id, name: staffUser.name })
		.from(staffUser)
		.where(
			currentOwnerId
				? or(isNull(staffUser.disabledAt), eq(staffUser.id, currentOwnerId))
				: isNull(staffUser.disabledAt)
		)
		.orderBy(asc(staffUser.name));
}

export async function getAnswerForAdmin(
	db: Db,
	id: string,
	locale?: string
): Promise<AdminAnswer | null> {
	const [row] = await listAnswersForAdmin(db, new Date(), locale, [id]);
	return row ?? null;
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
	const now = new Date();
	const [row] = await db
		.insert(answer)
		.values({
			slug: input.slug,
			categoryId: input.categoryId,
			published: input.published ?? false,
			tier: input.tier ?? 'request',
			position:
				input.position ?? lastPosition(answer.position, answer.categoryId, input.categoryId),
			// The app's clock, not the database's: `answerState` compares it with a review's.
			contentChangedAt: now,
			textChangedAt: now
		})
		.returning({ id: answer.id });

	if (!row) throw new Error('failed to insert answer');
	return row.id;
}

/** A slug another transaction took is skipped, and the caller chooses again for that item. */
export async function createAnswersWithText(
	db: Db,
	input: {
		categoryId: string;
		tier: AnswerTier;
		locale: string;
		items: { slug: string; question: string; answer: string }[];
	}
): Promise<Map<string, string>> {
	if (input.items.length === 0) return new Map();
	const now = new Date();
	const first = lastPosition(answer.position, answer.categoryId, input.categoryId);
	const rows = await db
		.insert(answer)
		.values(
			input.items.map((item, index) => ({
				slug: item.slug,
				categoryId: input.categoryId,
				published: false,
				tier: input.tier,
				position: sql`${first} + ${index}`,
				contentChangedAt: now,
				textChangedAt: now
			}))
		)
		.onConflictDoNothing({ target: answer.slug })
		.returning({ id: answer.id, slug: answer.slug });
	// By slug, since RETURNING guarantees no order.
	const ids = new Map(rows.map((row) => [row.slug, row.id]));
	const placed = input.items.filter((item) => ids.has(item.slug));
	if (placed.length > 0) {
		await db.insert(answerTranslation).values(
			placed.map((item) => ({
				answerId: ids.get(item.slug)!,
				locale: input.locale,
				question: item.question,
				normalized: normalizeQuestion(item.question),
				answer: item.answer
			}))
		);
	}
	return ids;
}

export async function updateAnswer(
	db: Db,
	id: string,
	input: Partial<{
		slug: string;
		categoryId: string;
		published: boolean;
		tier: AnswerTier;
		ownerStaffId: string | null;
		reviewIntervalDays: number | null;
		reviewedAt: Date;
		reviewedByStaffId: string | null;
		autoSendApprovedAt: Date | null;
		autoSendApprovedByStaffId: string | null;
	}>
): Promise<boolean> {
	const now = new Date();
	const visible = (
		[
			[answer.published, input.published],
			[answer.tier, input.tier],
			[answer.categoryId, input.categoryId]
		] as const
	)
		.filter(([, value]) => value !== undefined)
		.map(([column, value]) => sql`${column} IS DISTINCT FROM ${sql.param(value, column)}`);
	const changed = await db
		.update(answer)
		.set({
			...input,
			updatedAt: now,
			...(input.categoryId !== undefined && {
				position: positionAfterMove(answer.position, answer.categoryId, input.categoryId)
			}),
			...(visible.length > 0 && {
				contentChangedAt: sql`CASE WHEN ${sql.join(visible, sql` OR `)} THEN ${sql.param(now, answer.contentChangedAt)} ELSE ${answer.contentChangedAt} END`
			})
		})
		.where(eq(answer.id, id))
		.returning({ id: answer.id });
	return changed.length > 0;
}

/** The caller holds a lock on every row. */
export const reorderAnswers = (db: Db, categoryId: string, ids: readonly string[]) =>
	writeOrder(db, answer, ids, eq(answer.categoryId, categoryId));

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
	const row = { ...values, normalized: normalizeQuestion(values.question) };
	await db
		.insert(answerTranslation)
		.values({ answerId, locale, ...row })
		.onConflictDoUpdate({
			target: [answerTranslation.answerId, answerTranslation.locale],
			set: row
		});
}

/** Writes only locales that differ: moving the dates on an unchanged save would undo the review. */
export async function writeAnswerTranslations(
	db: Db,
	answerId: string,
	values: Map<string, { question: string; answer: string }>
): Promise<boolean> {
	const stored = await db
		.select({
			locale: answerTranslation.locale,
			question: answerTranslation.question,
			answer: answerTranslation.answer
		})
		.from(answerTranslation)
		.where(eq(answerTranslation.answerId, answerId));
	const before = new Map(stored.map((row) => [row.locale, row]));
	// A text written through the API may hold CRLF, which a form posts back as LF: no edit.
	const same = (was: string | undefined, now: string) =>
		was !== undefined && toLf(was) === toLf(now);
	const changed = [...values].filter(([locale, entry]) => {
		const was = before.get(locale);
		return !same(was?.question, entry.question) || !same(was?.answer, entry.answer);
	});
	if (changed.length === 0) return false;
	for (const [locale, entry] of changed) {
		await setAnswerTranslation(db, answerId, locale, entry);
	}
	await markAnswerTextChanged(db, answerId);
	return true;
}

export async function markAnswerTextChanged(db: Db, answerId: string): Promise<void> {
	const now = new Date();
	await db
		.update(answer)
		.set({ textChangedAt: now, contentChangedAt: now, updatedAt: now })
		.where(eq(answer.id, answerId));
}

export async function missingReferenceTargets(
	db: Db,
	references: { kind: AnswerReferenceKind; targetId: string }[]
): Promise<boolean> {
	const table = { control, document, certification } as const;
	// One after another: this runs on a transaction's single connection.
	for (const kind of ['control', 'document', 'certification'] as const) {
		const ids = [
			...new Set(references.filter((item) => item.kind === kind).map((item) => item.targetId))
		];
		if (ids.length === 0) continue;
		const found = await db
			.select({ id: table[kind].id })
			.from(table[kind])
			.where(inArray(table[kind].id, ids));
		if (found.length !== ids.length) return true;
	}
	return false;
}

export async function setAnswerReferences(
	db: Db,
	answerId: string,
	references: { kind: AnswerReferenceKind; targetId: string }[]
): Promise<void> {
	await db.delete(answerReference).where(eq(answerReference.answerId, answerId));
	if (references.length > 0) {
		await db.insert(answerReference).values(references.map((item) => ({ answerId, ...item })));
	}
}

/** On false the caller must roll back: the old rows are already deleted. */
export async function setAnswerFrameworkRefs(
	db: Db,
	answerId: string,
	refs: { framework: Framework; ref: string }[]
): Promise<boolean> {
	await db.delete(answerFrameworkRef).where(eq(answerFrameworkRef.answerId, answerId));
	if (refs.length === 0) return true;
	const written = await db
		.insert(answerFrameworkRef)
		.values(refs.map((item) => ({ answerId, ...item })))
		.onConflictDoNothing()
		.returning({ ref: answerFrameworkRef.ref });
	return written.length === refs.length;
}

export async function addAnswerVariant(
	db: Db,
	input: {
		answerId: string;
		locale: string;
		question: string;
		normalized: string;
		source: 'staff' | 'agent' | 'import' | 'service';
	}
): Promise<boolean> {
	const written = await db
		.insert(answerVariant)
		.values(input)
		.onConflictDoNothing()
		.returning({ id: answerVariant.id });
	return written.length > 0;
}

export async function deleteAnswerVariant(
	db: Db,
	answerId: string,
	variantId: string
): Promise<string | null> {
	const [row] = await db
		.delete(answerVariant)
		.where(and(eq(answerVariant.id, variantId), eq(answerVariant.answerId, answerId)))
		.returning({ locale: answerVariant.locale });
	return row?.locale ?? null;
}
