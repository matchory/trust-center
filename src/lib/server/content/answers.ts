import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { type AnswerState, answerState } from '../../answers/state';
import { nameOf } from '../../admin/names';
import {
	DEFAULT_REVIEW_INTERVAL_DAYS,
	type AnswerReferenceKind,
	type AnswerTier,
	type Framework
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
	/** The locale the name is written in, for the fallback notice. */
	nameLocale: string;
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
	const rowsByCategory = groupByKey(rows, (row) => row.categoryId);

	const groups: PublicAnswerGroup[] = [];

	for (const categoryId of categoryIds) {
		// The reader's name, else the default locale's, else one in any locale,
		// marked as a fallback like the default's: search and section presence
		// count every published public answer (`publicAnswer()`), so the page must
		// not drop one for its heading's language. Only a category with no name
		// at all, which neither the console nor an operation saves, has none.
		const named = (namesByCategory.get(categoryId) ?? []).map((row) => ({
			locale: row.locale,
			value: row.name
		}));
		const picked = pickTranslation(named, opts.locale, opts.defaultLocale);
		// Sorted only here, so "any" is the same locale on every load.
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
	variants: { id: string; locale: string; question: string; source: string }[];
	/** Only references whose target still exists, named in the reader's locale. */
	references: { kind: AnswerReferenceKind; targetId: string; label: string }[];
	frameworkRefs: { framework: Framework; ref: string }[];
	translations: { locale: string; question: string; answer: string }[];
	questions: Record<string, string>;
	/** What an operation's `expectedUpdatedAt` is compared with. */
	updatedAt: Date;
}

/**
 * A reference whose target still exists: a control, a document or a
 * certification that has been deleted leaves its row behind (`target_id` is no
 * foreign key, there being three target tables), and a dangling row is not a
 * citation.
 */
function liveReference(): SQL {
	return sql`(
		(${answerReference.kind} = 'control' AND EXISTS (SELECT 1 FROM ${control} WHERE ${control.id} = ${answerReference.targetId}))
		OR (${answerReference.kind} = 'document' AND EXISTS (SELECT 1 FROM ${document} WHERE ${document.id} = ${answerReference.targetId}))
		OR (${answerReference.kind} = 'certification' AND EXISTS (SELECT 1 FROM ${certification} WHERE ${certification.id} = ${answerReference.targetId}))
	)`;
}

/** How many of each answer's references still point at something; answers with none are absent. */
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

/**
 * The references that still point at something, named for a person: a control
 * or document by its title in their locale (else the default's, else any), a
 * certification by its framework, which is its one untranslated name.
 */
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
	// An empty list is drizzle's `false`, so a kind nothing cites matches nothing.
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

/**
 * An answer's state from its row and what was counted for it. The console's
 * list and the library search both put it together here, so the state an
 * agent ranks by is the one a person reads.
 */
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
	// The answer's length in the default locale; an answer not yet written in
	// it is measured by its longest translation, so it is not called thin for
	// a missing locale alone.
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

/** The state of each of these answers, in the same batched reads as the console's list. */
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

/** Every answer, or only those in `ids`: one answer's read is the same shape, not a scan. */
export async function listAnswersForAdmin(
	db: Db,
	now = new Date(),
	locale = getConfig().defaultLocale,
	ids?: string[]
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

/**
 * The answers to look at first: the ones whose state ranks highest, ties by
 * slug so the list does not shuffle between loads. Capped, because the list is
 * a place to start, not an inventory (that is the FAQ list). Reads and ranks
 * the whole library, so it is for one console page, not a hot path.
 */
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

/**
 * The people an answer may be given to: everyone who can sign in, plus the
 * current owner even once disabled, so the select can still show who it is.
 */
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

/**
 * The position after every answer of the category: a new answer, or one moved
 * into the category, goes last rather than at 0, where it would sort among the
 * first by slug, a place nobody chose.
 */
const lastIn = (categoryId: string) =>
	sql<number>`(SELECT coalesce(max(${answer.position}) + 1, 0) FROM ${answer} WHERE ${answer.categoryId} = ${categoryId})`;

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
			position: input.position ?? lastIn(input.categoryId),
			// The app's clock, as a review's is: the two are compared
			// (`answerState`), and the database's clock need not agree with it.
			contentChangedAt: now,
			textChangedAt: now
		})
		.returning({ id: answer.id });

	if (!row) throw new Error('failed to insert answer');
	return row.id;
}

/**
 * New answers, each with its text in one locale, in a statement per table
 * however many there are: the import's writer. A new answer has no stored text
 * to compare with, so this is the one other writer of an answer's text beside
 * `writeAnswerTranslations`, and stamps the dates `createAnswer` does.
 *
 * An item whose slug another transaction took after the caller chose it is
 * skipped, not a fault: the result maps each slug that was placed to its id,
 * and the caller chooses again for the rest.
 */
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
	// After the category's last answer, in the sheet's order: an import is a
	// questionnaire read top to bottom, and that is the order it lands in.
	// Read as text: `db.execute` applies no type parsers.
	const [last] = (await db.execute(
		sql`SELECT ${lastIn(input.categoryId)}::text AS next`
	)) as unknown as { next: string }[];
	const first = Number(last?.next ?? 0);
	const rows = await db
		.insert(answer)
		.values(
			input.items.map((item, index) => ({
				slug: item.slug,
				categoryId: input.categoryId,
				published: false,
				tier: input.tier,
				position: first + index,
				contentChangedAt: now,
				textChangedAt: now
			}))
		)
		.onConflictDoNothing({ target: answer.slug })
		.returning({ id: answer.id, slug: answer.slug });
	// Matched by slug, which is unique, rather than trusting RETURNING's order.
	const ids = new Map(rows.map((row) => [row.slug, row.id]));
	const placed = input.items.filter((item) => ids.has(item.slug));
	if (placed.length > 0) {
		await db.insert(answerTranslation).values(
			placed.map((item) => ({
				answerId: ids.get(item.slug)!,
				locale: input.locale,
				question: item.question,
				answer: item.answer
			}))
		);
	}
	return ids;
}

/**
 * Moves `content_changed_at` in the same statement when what a reader sees
 * changes: publication, tier or category, compared with the row as stored, so
 * no caller has to read it first or remember to. Text changes are stamped by
 * `writeAnswerTranslations`. An answer moved to another category goes last in
 * it, as a new one does; its place in the old one meant nothing in the new.
 * The order within a category is `reorderAnswers`'s.
 */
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
	// The app's clock, as `createAnswer`'s: a review's is compared with it.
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
				position: sql`CASE WHEN ${answer.categoryId} IS DISTINCT FROM ${sql.param(input.categoryId, answer.categoryId)} THEN ${lastIn(input.categoryId)} ELSE ${answer.position} END`
			}),
			...(visible.length > 0 && {
				contentChangedAt: sql`CASE WHEN ${sql.join(visible, sql` OR `)} THEN ${sql.param(now, answer.contentChangedAt)} ELSE ${answer.contentChangedAt} END`
			})
		})
		.where(eq(answer.id, id))
		.returning({ id: answer.id });
	return changed.length > 0;
}

/**
 * Writes `position = index` for each id, within the category. It does not
 * touch `updatedAt`: order is the list's, not part of an answer's editable
 * version, so reordering never turns an open editor's save into a stale
 * conflict.
 */
export async function reorderAnswers(
	db: Db,
	categoryId: string,
	ids: readonly string[]
): Promise<void> {
	for (const [position, id] of ids.entries()) {
		await db
			.update(answer)
			.set({ position })
			.where(and(eq(answer.id, id), eq(answer.categoryId, categoryId)));
	}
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

/**
 * The one writer of a stored answer's text (a new one's is
 * `createAnswersWithText`'s). Compared with what is stored first, so a save
 * that sends the same text (or no locale at all) is not a change: only
 * the locales that differ are written, and only then do the text and content
 * dates move, so it neither moves the portal's "Last updated" nor undoes the
 * review an approval rests on. Returns whether anything changed.
 */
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
	// A text stored before forms were read with `readForm` may hold CRLF, which
	// the same text saved again no longer does: a line break is not an edit.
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
	// The app's clock, as `createAnswer`'s: a review's is compared with it.
	const now = new Date();
	await db
		.update(answer)
		.set({ textChangedAt: now, contentChangedAt: now, updatedAt: now })
		.where(eq(answer.id, answerId));
	return true;
}

/** Whether any target names nothing: the set's own check, since `target_id` has no foreign key. */
export async function missingReferenceTargets(
	db: Db,
	references: { kind: AnswerReferenceKind; targetId: string }[]
): Promise<boolean> {
	const table = { control, document, certification } as const;
	// One after another: this runs on an operation's transaction, one connection.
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

/** The complete set, replaced: an empty one clears it. */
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

/**
 * The complete set, replaced. Returns false, writing nothing that survives the
 * caller's transaction, when a ref is already mapped to another answer: one
 * answer per framework question, the key being the question.
 */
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

/** False when the variant is already there (same answer, locale and normalised question). */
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

/** The deleted variant's locale, or null when this answer has no such variant. */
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
