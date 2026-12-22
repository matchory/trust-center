import { m } from '#lib/paraglide/messages.js';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { normalizeQuestion } from '../../../answers/normalize';
import {
	ANSWER_OUTCOMES,
	ANSWER_REFERENCE_KINDS,
	ANSWER_TIERS,
	DEFAULT_REVIEW_INTERVAL_DAYS,
	FRAMEWORKS
} from '../../../content-types';
import { resolveMetaAction, translationAction } from '../../admin/actions';
import { recordEvent, recordEvents } from '../../audit';
import { MATCHED_ON, searchLibrary } from '../../content/answer-library';
import {
	type AdminAnswer,
	addAnswerVariant,
	createAnswer,
	createAnswersWithText,
	deleteAnswerVariant,
	missingReferenceTargets,
	reorderAnswers,
	setAnswerFrameworkRefs,
	setAnswerReferences,
	deleteAnswer,
	getAnswerForAdmin,
	listAnswersForAdmin,
	updateAnswer,
	writeAnswerTranslations
} from '../../content/answers';
import { dedupeBy } from '../../collections';
import type { Db } from '../../db';
import {
	answer,
	answerGap,
	answerCategory,
	answerCategoryTranslation,
	answerOutcome,
	answerTranslation,
	answerVariant
} from '../../db/schema';
import { IMPORT_ROWS_MAX } from '../../answers/sheet';
import { slugAllocator, slugField, slugFrom } from '../../slug';
import {
	actorColumns,
	actorToAudit,
	defineOperation,
	requireStaffId,
	type OpContext
} from '../define';
import { getConfig } from '../../config';
import { lockKey } from '../../jobs/runner';
import { OpError } from '../errors';
import {
	NOT_REMOVABLE,
	ANSWER_REFERENCES_MAX,
	auditName,
	changesOf,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	FRAMEWORK_REFS_MAX,
	lockCurrent,
	named,
	namesFromInput,
	namesOf,
	orderListField,
	pinUpdatedAt,
	QUESTION_MAX,
	readTranslationChange,
	readTranslationInput,
	requireEvery,
	reviewedChange,
	reviewedText,
	sameMembers,
	sameOrder,
	textField,
	TRANSLATION_MAX,
	translationsInput,
	VARIANT_QUESTION_MAX,
	VARIANTS_MAX,
	withIsoUpdatedAt,
	listed,
	tierChange
} from './shared';

/**
 * The FAQ editor's actions as operations (operations spec §Operations), one
 * to one with `admin/faq/*`. Publishing or withdrawing an answer is the
 * change an agent must have confirmed; an unpublished answer is staff-only
 * whatever its tier.
 */

const answerStateShape = z.object({
	accepted: z.number(),
	offered: z.number(),
	freshness: z.enum(['never_reviewed', 'fresh', 'due', 'stale']),
	detail: z.enum(['thin', 'ok', 'long']),
	references: z.number(),
	changedSinceReview: z.boolean(),
	autoSend: z.boolean(),
	attention: z.number()
});

/**
 * A framework question number, upper case: the mapping's key is the question,
 * and EKM-01 and ekm-01 are one question however a spreadsheet spelled it.
 */
const frameworkRefField = z
	.string()
	.regex(/^[A-Za-z&]{2,6}-\d{2}(\.\d{1,2})?$/)
	.transform((ref) => ref.toUpperCase());

const answerAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	categoryId: z.string(),
	published: z.boolean(),
	tier: z.enum(ANSWER_TIERS),
	position: z.number(),
	ownerStaffId: z.string().nullable(),
	reviewIntervalDays: z.number().nullable(),
	reviewedAt: z.string().nullable(),
	autoSendApprovedAt: z.string().nullable(),
	state: answerStateShape,
	variants: z.array(
		z.object({ id: z.string(), locale: z.string(), question: z.string(), source: z.string() })
	),
	references: z.array(
		z.object({ kind: z.enum(ANSWER_REFERENCE_KINDS), targetId: z.string(), label: z.string() })
	),
	frameworkRefs: z.array(z.object({ framework: z.enum(FRAMEWORKS), ref: z.string() })),
	translations: z.array(z.object({ locale: z.string(), question: z.string(), answer: z.string() })),
	questions: z.record(z.string(), z.string()),
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

/** The admin shape's dates are Dates for the console; an operation's output is JSON. */
function jsonShape(row: AdminAnswer) {
	return {
		...withIsoUpdatedAt(row),
		reviewedAt: row.reviewedAt?.toISOString() ?? null,
		autoSendApprovedAt: row.autoSendApprovedAt?.toISOString() ?? null
	};
}

async function adminShape(ctx: OpContext, id: string) {
	const row = await getAnswerForAdmin(ctx.db, id, ctx.locale);
	if (!row) throw new OpError('not_found');
	return jsonShape(row);
}

/** An answer's question per locale: the name a person reads it by. */
const questionsOf = (db: Db, id: string) =>
	namesOf(db, answerTranslation.answerId, answerTranslation.question, id);

const TRANSLATED = {
	table: answer,
	owner: answerTranslation.answerId,
	required: ['question', 'answer']
} as const;

/**
 * What a reader of a published answer sees, so changing it is reviewed; a call
 * that waits names every field it moves.
 */
const REVIEWED = { slug: m.pending_field_slug, categoryId: m.pending_field_category } as const;
const DESCRIBED = {
	...REVIEWED,
	ownerStaffId: m.pending_field_owner,
	reviewIntervalDays: m.pending_field_review_interval
} as const;

/** Both fields are required (`TRANSLATED`), so every locale read carries both. */
const answerTexts = (values: Map<string, Record<string, string | null>>) =>
	new Map(
		[...values].map(([locale, entry]) => [
			locale,
			{ question: entry.question!, answer: entry.answer! }
		])
	);

const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'answer',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

/** Locale check shared by the operations that take a questionnaire's locale. */
function enabledLocale(locale: string) {
	if (!getConfig().locales.includes(locale)) {
		throw new OpError('invalid', {
			field: 'locale',
			locale,
			detail: `locale ${locale} is not enabled`
		});
	}
}

/**
 * Who wrote a variant or an outcome: a service principal, an agent through its
 * grant, else the person.
 */
const sourceOf = (ctx: OpContext) =>
	ctx.actor.kind === 'service' ? 'service' : ctx.actor.via.kind === 'oauth' ? 'agent' : 'staff';

export const listAnswers = defineOperation({
	name: 'answers.list',
	title: 'List answers',
	summary: 'List every FAQ answer, published or not, with its translations.',
	role: 'contributor',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(answerAdmin),
	run: async (ctx) => (await listAnswersForAdmin(ctx.db)).map(jsonShape)
});

export const getAnswer = defineOperation({
	name: 'answers.get',
	title: 'Get answer',
	summary: 'Read one FAQ answer, including the updatedAt an update must send back.',
	role: 'contributor',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: byId,
	output: answerAdmin,
	run: async (ctx, input) => adminShape(ctx, input.id)
});

export const createAnswerOp = defineOperation({
	name: 'answers.create',
	title: 'Create answer',
	summary:
		'Create an unpublished FAQ answer in a category, with its tier (default request) and its question and answer per locale. Without a slug, one is made from the question in the default locale.',
	role: 'approver',
	scope: 'content:write',
	// An answer starts unpublished (the console's create form offers no
	// publish), so creating one needs nobody's confirmation.
	agent: 'allowed',
	uniqueField: 'slug',
	foreignKeyFields: { answer_category_id_answer_category_id_fk: 'categoryId' },
	input: z.object({
		slug: slugField.optional(),
		categoryId: z.string().uuid(),
		tier: z.enum(ANSWER_TIERS).default('request'),
		translations: translationsInput.optional()
	}),
	output: answerAdmin,
	run: async (ctx, input) => {
		const values = readTranslationInput(input.translations ?? {}, TRANSLATED);
		const questions = namesFromInput(values, 'question');
		const name = auditName(questions);
		const slug = await createSlug(ctx.db, answer.slug, input.slug, name);
		const id = await createAnswer(ctx.db, {
			slug,
			categoryId: input.categoryId,
			tier: input.tier
		});
		await writeAnswerTranslations(ctx.db, id, answerTexts(values));
		await recordEvent(ctx.db, {
			action: 'answer.created',
			...audited(ctx, id),
			meta: { slug, name, categoryId: input.categoryId, tier: input.tier }
		});
		return adminShape(ctx, id);
	}
});

export const updateAnswerOp = defineOperation({
	name: 'answers.update',
	title: 'Update answer',
	summary:
		"Change an FAQ answer's slug, category, published flag, tier, owner and review interval (days, 1 to 1095; null for the default). An answer moved to another category goes last in it; the order within a category is answers.reorder's. Publishing, withdrawing, changing the tier of a published answer, or changing the review interval of an answer approved for sending without review waits for your person to confirm it, and must be the only change in its call. When an admin has put answers under review, a change to the slug or category of a published answer waits too.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	uniqueField: 'slug',
	foreignKeyFields: {
		answer_category_id_answer_category_id_fk: 'categoryId',
		answer_owner_staff_id_staff_user_id_fk: 'ownerStaffId'
	},
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		slug: slugField,
		categoryId: z.string().uuid(),
		published: z.boolean(),
		tier: z.enum(ANSWER_TIERS),
		ownerStaffId: z.string().uuid().nullable(),
		reviewIntervalDays: z.number().int().min(1).max(1095).nullable()
	}),
	output: answerAdmin,
	// Publishing or withdrawing an answer, or moving a published one to another
	// tier, is a person's decision, and what they confirm must be exactly that:
	// one that also rewrites the answer is refused (see controls.update). So is
	// the review interval of an answer approved for sending without review: a
	// longer one turns an overdue review fresh, and with it the approval back on.
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: answer.slug,
				categoryId: answer.categoryId,
				published: answer.published,
				tier: answer.tier,
				ownerStaffId: answer.ownerStaffId,
				reviewIntervalDays: answer.reviewIntervalDays,
				autoSendApprovedAt: answer.autoSendApprovedAt,
				updatedAt: answer.updatedAt
			})
			.from(answer)
			.where(eq(answer.id, input.id))
			// Locked: the runner decides the mode from this in the operation's own
			// transaction, so an approval cannot arrive between the two reads.
			.for('update');
		if (!row) return null;
		return { ...row, label: named(await questionsOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	agent: (input, current) => {
		if (!current) return 'allowed';
		const changed = (
			['slug', 'categoryId', 'published', 'tier', 'ownerStaffId', 'reviewIntervalDays'] as const
		).filter((field) => input[field] !== current[field]);
		// An unpublished answer's tier is staff-only bookkeeping; a published
		// one's decides who is given it.
		const waiting = changed.includes('published')
			? 'published'
			: changed.includes('tier') && current.published
				? 'tier'
				: changed.includes('reviewIntervalDays') && current.autoSendApprovedAt !== null
					? 'reviewIntervalDays'
					: null;
		if (waiting === null) return 'allowed';
		if (changed.length > 1) {
			throw new OpError('invalid', {
				field: waiting,
				detail: {
					published:
						'publishing or withdrawing must change nothing else; save the other changes first, then ask for the publish alone',
					tier: 'changing the tier of a published answer must change nothing else; save the other changes first, then ask for the tier alone',
					reviewIntervalDays:
						'changing the review interval of an answer approved for sending without review must change nothing else; save the other changes first, then ask for the interval alone'
				}[waiting]
			});
		}
		return 'confirm';
	},
	review: {
		type: 'answers',
		when: (input, current) => !!current?.published && changesOf(input, current, REVIEWED).length > 0
	},
	describe: (input, current, locale) => {
		const label = current?.label ?? input.slug;
		if (
			current &&
			current.autoSendApprovedAt !== null &&
			input.reviewIntervalDays !== current.reviewIntervalDays
		) {
			// Waits only on an approved answer, and alone (see agent above).
			const every = (days: number | null) =>
				days === null
					? m.pending_answer_interval_default({ days: DEFAULT_REVIEW_INTERVAL_DAYS }, { locale })
					: m.pending_answer_interval_days({ days }, { locale });
			return m.pending_answer_interval(
				{
					item: m.pending_item_answer({ label }, { locale }),
					from: every(current.reviewIntervalDays),
					to: every(input.reviewIntervalDays)
				},
				{ locale }
			);
		}
		if (current && input.published === current.published && input.tier !== current.tier) {
			// The sentence a person reads on the Agents page; as for documents.
			return tierChange(
				m.pending_item_answer_published({ label }, { locale }),
				current.tier,
				input.tier,
				locale
			);
		}
		if (current && input.published === current.published) {
			return reviewedChange(
				m.pending_item_answer_published({ label }, { locale }),
				changesOf(input, current, DESCRIBED, ['categoryId', 'ownerStaffId'], locale),
				locale
			);
		}
		const item = m.pending_item_answer({ label }, { locale });
		if (!input.published) return m.pending_withdraw({ item }, { locale });
		// Publishing a public-tier answer opens it to every visitor, which the
		// person must be able to tell from the wording alone: an unpublished
		// answer's tier changes without confirmation, so the tier it is published
		// at may be one an agent chose. A publish changes nothing else, so the
		// input's tier is the one it is published at.
		return input.tier === 'public'
			? m.pending_publish_everyone({ item }, { locale })
			: m.pending_publish({ item }, { locale });
	},
	// A change that waits is pinned to the version it was described from, and a
	// stale one is a conflict at once rather than a request that fails later.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		const { id } = input;
		const meta = {
			slug: input.slug,
			categoryId: input.categoryId,
			published: input.published,
			tier: input.tier,
			ownerStaffId: input.ownerStaffId,
			reviewIntervalDays: input.reviewIntervalDays
		};
		await updateAnswer(ctx.db, id, meta);
		const shape = await adminShape(ctx, id);
		await recordEvent(ctx.db, {
			action: resolveMetaAction('answer', meta, (d) => d.published && d.tier === 'public'),
			...audited(ctx, id),
			meta: {
				...meta,
				name: auditName(shape.questions),
				...ctx.confirmation
			}
		});
		return shape;
	}
});

const EVERY_ANSWER = 'ids must name every answer of the category, each once';

/**
 * Locks the category's row. An answer created in the category or moved into
 * it checks its foreign key with a share lock on this row, so holding it
 * serialises those against a reorder, and two reorders of one category
 * (`controls.reorder` locks its group the same way).
 */
async function lockCategory(db: Db, categoryId: string) {
	const [row] = await db
		.select({ slug: answerCategory.slug })
		.from(answerCategory)
		.where(eq(answerCategory.id, categoryId))
		.for('update');
	return row;
}

/**
 * The category's answers in the order the console and the portal show
 * (position, then slug), locked in id order first, which no write changes, so
 * none moves out of the category or is deleted under the call and no two
 * lockers of several answers can each hold one the other waits for.
 */
async function members(db: Db, categoryId: string) {
	await db
		.select({ id: answer.id })
		.from(answer)
		.where(eq(answer.categoryId, categoryId))
		.orderBy(asc(answer.id))
		.for('update');
	return db
		.select({ id: answer.id, slug: answer.slug, published: answer.published })
		.from(answer)
		.where(eq(answer.categoryId, categoryId))
		.orderBy(asc(answer.position), asc(answer.slug));
}

const categoryNames = (db: Db, categoryId: string) =>
	namesOf(db, answerCategoryTranslation.categoryId, answerCategoryTranslation.name, categoryId);

export const reorderAnswersOp = defineOperation({
	name: 'answers.reorder',
	title: 'Reorder answers',
	summary:
		"Set the order of a category's FAQ answers: ids is every answer of the category, each once, in the new order. expectedOrder, if sent, is the order you last read, and a call made after the order changed is a conflict. When an admin has put answers under review, an order that moves a published answer waits for your person.",
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	// Order changes no answer's text, tier or visibility, so it is the agent's
	// to set; only under review does moving a published one wait.
	agent: 'allowed',
	input: z.object({
		categoryId: z.string().uuid(),
		ids: orderListField,
		// The order the caller last read, as `expectedUpdatedAt` is a row's
		// version. The console posts the order its list loaded, and a pending
		// reorder carries the one it was described from; optional for a caller
		// that means to set the order whatever it now is.
		expectedOrder: orderListField.optional()
	}),
	output: z.array(answerAdmin),
	// The mode is decided from what this reads, so it reads under the locks
	// `run` then holds in the same transaction.
	current: async (ctx, input) => {
		const category = await lockCategory(ctx.db, input.categoryId);
		if (!category) return null;
		const rows = await members(ctx.db, input.categoryId);
		const ids = rows.map((row) => row.id);
		const questions =
			ids.length === 0
				? []
				: await ctx.db
						.select({
							id: answerTranslation.answerId,
							locale: answerTranslation.locale,
							question: answerTranslation.question
						})
						.from(answerTranslation)
						.where(inArray(answerTranslation.answerId, ids));
		return {
			order: ids,
			published: new Set(rows.filter((row) => row.published).map((row) => row.id)),
			label: named(await categoryNames(ctx.db, input.categoryId), ctx.locale, category.slug),
			labels: new Map(
				rows.map((row) => [
					row.id,
					named(
						Object.fromEntries(
							questions.filter((item) => item.id === row.id).map((q) => [q.locale, q.question])
						),
						ctx.locale,
						row.slug
					)
				])
			)
		};
	},
	// A list that does not name the category's answers is refused by `run`,
	// not queued for a person to confirm something that cannot apply.
	review: {
		type: 'answers',
		when: (input, current) =>
			!!current &&
			sameMembers(input.ids, current.order) &&
			input.ids.some((id, index) => current.published.has(id) && current.order[index] !== id)
	},
	// `pin` has refused any id the category does not hold, so every one has a name.
	describe: (input, current, locale) =>
		m.pending_reorder_answers(
			{
				label: current?.label ?? m.pending_unknown({}, { locale }),
				list: listed(input.ids, current?.labels, locale)
			},
			{ locale }
		),
	// A waiting reorder is pinned to the order it was described from, so
	// confirming it after somebody reordered the category fails rather than
	// undoing their order. An order the agent sent must be that one: a stale
	// one is a conflict at once, not a request that fails later (as
	// `pinUpdatedAt`).
	pin: (input, current) => {
		if (!current) return input;
		if (input.expectedOrder && !sameOrder(input.expectedOrder, current.order)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireEvery(input.ids, current.order, 'ids', EVERY_ANSWER);
		return { ...input, expectedOrder: current.order };
	},
	run: async (ctx, input) => {
		if (!(await lockCategory(ctx.db, input.categoryId))) throw new OpError('not_found');
		const order = (await members(ctx.db, input.categoryId)).map((row) => row.id);
		if (input.expectedOrder && !sameOrder(input.expectedOrder, order)) {
			throw new OpError('conflict', { field: 'expectedOrder' });
		}
		requireEvery(input.ids, order, 'ids', EVERY_ANSWER);
		// The order that stands: nothing is written, and above all no event.
		if (!sameOrder(input.ids, order)) {
			await reorderAnswers(ctx.db, input.categoryId, input.ids);
			await recordEvent(ctx.db, {
				action: 'answer.reordered',
				actor: actorToAudit(ctx.actor),
				subjectType: 'answer_category',
				subjectId: input.categoryId,
				ip: ctx.ip,
				ua: ctx.ua,
				meta: {
					name: auditName(await categoryNames(ctx.db, input.categoryId)),
					ids: input.ids,
					...ctx.confirmation
				}
			});
		}
		return (await listAnswersForAdmin(ctx.db, new Date(), ctx.locale))
			.filter((row) => row.categoryId === input.categoryId)
			.map(jsonShape);
	}
});

/** What a person confirms for review and auto-send: the answer, read as they read it. */
async function stateCurrent(ctx: OpContext, id: string) {
	const [row] = await ctx.db
		.select({
			slug: answer.slug,
			published: answer.published,
			autoSendApprovedAt: answer.autoSendApprovedAt,
			updatedAt: answer.updatedAt
		})
		.from(answer)
		.where(eq(answer.id, id))
		// Locked: the runner decides the mode from this in the operation's own
		// transaction, so "already approved" cannot change between the two reads.
		.for('update');
	if (!row) return null;
	return { ...row, label: named(await questionsOf(ctx.db, id), ctx.locale, row.slug) };
}

export const markAnswerReviewed = defineOperation({
	name: 'answers.mark_reviewed',
	title: 'Mark answer reviewed',
	summary:
		'Record that someone has read this FAQ answer and it still holds. It waits for your person to confirm it: a review is a claim made in their name. Editing the text does not count as a review.',
	role: 'approver',
	// A person's judgement, never a service principal's (spec §Scopes, "Never for service principals").
	scope: null,
	current: (ctx, input) => stateCurrent(ctx, input.id),
	agent: 'confirm',
	describe: (input, current, locale) =>
		m.pending_answer_reviewed(
			{ item: m.pending_item_answer({ label: current?.label ?? input.id }, { locale }) },
			{ locale }
		),
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt }),
	output: answerAdmin,
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		await updateAnswer(ctx.db, input.id, {
			reviewedAt: new Date(),
			reviewedByStaffId: requireStaffId(ctx.actor)
		});
		const shape = await adminShape(ctx, input.id);
		await recordEvent(ctx.db, {
			action: 'answer.reviewed',
			...audited(ctx, input.id),
			meta: {
				name: auditName(shape.questions),
				...ctx.confirmation
			}
		});
		return shape;
	}
});

const UNPUBLISHED_APPROVAL = new OpError('invalid', {
	field: 'approved',
	detail: 'an unpublished answer cannot be approved for sending without review; publish it first'
});

export const setAnswerAutoSend = defineOperation({
	name: 'answers.set_auto_send',
	title: 'Set answer auto-send approval',
	summary:
		'Approve this FAQ answer for sending without review, or take that approval back. It waits for your person to confirm it, unless the answer is already in that state. Only a published answer can be approved, and the approval counts only while the answer is published, its review is not overdue, and its text has not changed since that review.',
	role: 'approver',
	// A person's judgement, never a service principal's (spec §Scopes, "Never for service principals").
	scope: null,
	current: (ctx, input) => stateCurrent(ctx, input.id),
	agent: (input, current) => {
		if (!current) return 'allowed';
		// Refused before anything waits, so no person is asked to confirm what
		// could never be applied.
		if (input.approved && !current.published) throw UNPUBLISHED_APPROVAL;
		return input.approved === (current.autoSendApprovedAt !== null) ? 'allowed' : 'confirm';
	},
	describe: (input, current, locale) => {
		const item = m.pending_item_answer({ label: current?.label ?? input.id }, { locale });
		return input.approved
			? m.pending_answer_auto_send({ item }, { locale })
			: m.pending_answer_auto_send_withdraw({ item }, { locale });
	},
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, approved: z.boolean() }),
	output: answerAdmin,
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const row = await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		if (input.approved && !row.published) throw UNPUBLISHED_APPROVAL;
		// Already in that state: nothing is written and, the log being
		// append-only, no event either.
		if (input.approved === (row.autoSendApprovedAt !== null)) return adminShape(ctx, input.id);
		await updateAnswer(ctx.db, input.id, {
			autoSendApprovedAt: input.approved ? new Date() : null,
			autoSendApprovedByStaffId: input.approved ? requireStaffId(ctx.actor) : null
		});
		const shape = await adminShape(ctx, input.id);
		await recordEvent(ctx.db, {
			action: input.approved ? 'answer.auto_send_approved' : 'answer.auto_send_revoked',
			...audited(ctx, input.id),
			meta: {
				name: auditName(shape.questions),
				...ctx.confirmation
			}
		});
		return shape;
	}
});

/**
 * Counted under a lock on the answer, so two adds at once cannot both read one
 * below the cap and pass it together. `no key update` serialises the adders
 * without blocking the key-share locks other rows' foreign keys take.
 */
async function countAnswerVariants(db: Db, answerId: string): Promise<number> {
	await db
		.select({ id: answer.id })
		.from(answer)
		.where(eq(answer.id, answerId))
		.for('no key update');
	const [row] = await db
		.select({ n: count() })
		.from(answerVariant)
		.where(eq(answerVariant.answerId, answerId));
	return row?.n ?? 0;
}

export const addAnswerVariantOp = defineOperation({
	name: 'answers.add_variant',
	title: 'Create answer question variant',
	summary: `Record another way this answer's question is asked, in a locale (up to ${VARIANT_QUESTION_MAX} characters; an answer holds at most ${VARIANTS_MAX}). It is matched without regard to case, spacing and a trailing question mark, so a variant that only differs in those is refused as a duplicate.`,
	role: 'approver',
	scope: 'content:write',
	// A variant only helps find the answer; nothing a visitor reads changes.
	agent: 'allowed',
	input: z.object({
		id: z.string().uuid(),
		locale: z.string().min(1),
		question: textField(VARIANT_QUESTION_MAX).trim().min(1)
	}),
	output: answerAdmin,
	run: async (ctx, input) => {
		enabledLocale(input.locale);
		const normalized = normalizeQuestion(input.question);
		if (!normalized) throw new OpError('invalid', { field: 'question', detail: 'required' });
		if ((await countAnswerVariants(ctx.db, input.id)) >= VARIANTS_MAX) {
			throw new OpError('invalid', {
				field: 'question',
				detail: `this answer already has ${VARIANTS_MAX} variants; delete one first`
			});
		}
		const added = await addAnswerVariant(ctx.db, {
			answerId: input.id,
			locale: input.locale,
			question: input.question,
			normalized,
			source: sourceOf(ctx)
		});
		if (!added) throw new OpError('invalid', { field: 'question', detail: 'duplicate' });
		const shape = await adminShape(ctx, input.id);
		await recordEvent(ctx.db, {
			action: 'answer.variant_added',
			...audited(ctx, input.id),
			meta: { name: auditName(shape.questions), locale: input.locale }
		});
		return shape;
	},
	// An id that names no answer is the foreign key's refusal, said as one.
	foreignKeyFields: { answer_variant_answer_id_answer_id_fk: 'id' }
});

export const deleteAnswerVariantOp = defineOperation({
	name: 'answers.delete_variant',
	title: 'Delete answer question variant',
	summary: 'Remove one question variant from an FAQ answer.',
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), variantId: z.string().uuid() }),
	output: answerAdmin,
	run: async (ctx, input) => {
		const locale = await deleteAnswerVariant(ctx.db, input.id, input.variantId);
		if (locale === null) throw new OpError('not_found');
		const shape = await adminShape(ctx, input.id);
		await recordEvent(ctx.db, {
			action: 'answer.variant_deleted',
			...audited(ctx, input.id),
			meta: { name: auditName(shape.questions), locale }
		});
		return shape;
	}
});

export const setAnswerReferencesOp = defineOperation({
	name: 'answers.set_references',
	title: 'Set answer references',
	summary: `Replace the controls, documents and certifications this FAQ answer cites (the complete set, at most ${ANSWER_REFERENCES_MAX}; an empty set clears it). Each target must exist.`,
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		references: z
			.array(z.object({ kind: z.enum(ANSWER_REFERENCE_KINDS), targetId: z.string().uuid() }))
			.max(ANSWER_REFERENCES_MAX)
	}),
	output: answerAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		// The same target twice is one citation.
		const references = dedupeBy(input.references, (item) => `${item.kind}:${item.targetId}`);
		if (await missingReferenceTargets(ctx.db, references)) {
			throw new OpError('invalid', {
				field: 'references',
				detail: 'it refers to something that does not exist'
			});
		}
		await setAnswerReferences(ctx.db, input.id, references);
		await updateAnswer(ctx.db, input.id, {});
		const shape = await adminShape(ctx, input.id);
		await recordEvent(ctx.db, {
			action: 'answer.references_set',
			...audited(ctx, input.id),
			meta: { name: auditName(shape.questions), count: references.length }
		});
		return shape;
	}
});

export const setAnswerFrameworkRefsOp = defineOperation({
	name: 'answers.set_framework_refs',
	title: 'Set answer framework mappings',
	summary: `Replace the framework questions (CAIQ v4 or HECVAT, such as EKM-01 or DATA-04.1) this FAQ answer answers: the complete set, at most ${FRAMEWORK_REFS_MAX}. A question can be mapped to one answer only.`,
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		refs: z
			.array(
				z.object({
					framework: z.enum(FRAMEWORKS),
					ref: frameworkRefField
				})
			)
			.max(FRAMEWORK_REFS_MAX)
	}),
	output: answerAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		const refs = dedupeBy(input.refs, (item) => `${item.framework}:${item.ref}`);
		// Every answer's rows were deleted and rewritten in this transaction, so a
		// refusal here rolls the whole replacement back.
		if (!(await setAnswerFrameworkRefs(ctx.db, input.id, refs))) {
			throw new OpError('invalid', { field: 'refs', detail: 'duplicate' });
		}
		await updateAnswer(ctx.db, input.id, {});
		const shape = await adminShape(ctx, input.id);
		await recordEvent(ctx.db, {
			action: 'answer.framework_refs_set',
			...audited(ctx, input.id),
			meta: { name: auditName(shape.questions), count: refs.length }
		});
		return shape;
	}
});

const libraryCandidate = z.object({
	answerId: z.string(),
	slug: z.string(),
	question: z.string(),
	answer: z.string(),
	locale: z.string(),
	isFallback: z.boolean(),
	tier: z.enum(ANSWER_TIERS),
	published: z.boolean(),
	matchedOn: z.enum(MATCHED_ON),
	rank: z.number(),
	state: answerStateShape
});

export const searchAnswersOp = defineOperation({
	name: 'answers.search',
	title: 'Search answer library',
	summary:
		"Find the library answers for one questionnaire question, best first: the answer mapped to the framework question you name (CAIQ v4 or HECVAT), then one whose question or a variant is the same question, then the closest by its words. Answers marked as a wrong match for this question are left out. Each comes with its state (review freshness, acceptance, references) for you to weigh; it never decides what to send. Drafts are included unless publishedOnly; check each answer's tier and published flag before giving it to anyone.",
	role: 'contributor',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({
		question: textField(QUESTION_MAX).trim().min(1),
		locale: z.string().min(1),
		framework: z.object({ framework: z.enum(FRAMEWORKS), ref: frameworkRefField }).optional(),
		limit: z.number().int().min(1).max(20).default(5),
		publishedOnly: z.boolean().default(false)
	}),
	output: z.array(libraryCandidate),
	run: async (ctx, input) => {
		enabledLocale(input.locale);
		return searchLibrary(ctx.db, { ...input, defaultLocale: getConfig().defaultLocale });
	}
});

export const recordAnswerOutcomeOp = defineOperation({
	name: 'answers.record_outcome',
	title: 'Record answer outcome',
	summary: `Report what happened to a library answer for one questionnaire question: accepted, edited (used after a change), rejected_match (the answer does not fit this question; it is then left out of search for it until a later accepted or edited outcome, or a phrasing staff add, for the same question; a phrasing staff already had does not count until it is deleted and added again) or rejected_answer (it fits but is wrong or out of date). An accepted or edited answer keeps the question as another phrasing of it (while the answer has fewer than ${VARIANTS_MAX}) and closes a reported gap for it.`,
	role: 'approver',
	scope: 'content:write',
	// A signal about the library, not a change to anything a visitor reads.
	agent: 'allowed',
	input: z.object({
		answerId: z.string().uuid(),
		locale: z.string().min(1),
		question: textField(QUESTION_MAX).trim().min(1),
		outcome: z.enum(ANSWER_OUTCOMES)
	}),
	output: z.object({ id: z.string(), variantAdded: z.boolean() }),
	run: async (ctx, input) => {
		enabledLocale(input.locale);
		const normalized = normalizeQuestion(input.question);
		// An outcome is a signal, not a decision, so it is no audit event: the row
		// carries its actor. The source is by who asked; `buyer_agent` is M5's.
		const source = sourceOf(ctx);
		const { staffId, servicePrincipalId } = actorColumns(ctx.actor);
		const [outcome] = await ctx.db
			.insert(answerOutcome)
			.values({
				answerId: input.answerId,
				locale: input.locale,
				question: input.question,
				normalized,
				outcome: input.outcome,
				source,
				staffUserId: staffId,
				servicePrincipalId
			})
			.returning({ id: answerOutcome.id });
		const none = { id: outcome!.id, variantAdded: false };
		// A question of punctuation alone has no phrasing to keep or gap to close.
		if (!normalized) return none;

		if (input.outcome === 'rejected_match') {
			// Only a phrasing an agent added goes with the rejection: one staff wrote
			// or imported is their claim, and deleting it here would leave no audit
			// event for it. A `service` phrasing stays too: an integration an
			// operator configured wrote it, which makes it the operator's claim as
			// much as staff's (S1b open question 3). Search leaves the answer out for
			// this question either way, until something later says otherwise
			// (`searchLibrary`).
			await ctx.db
				.delete(answerVariant)
				.where(
					and(
						eq(answerVariant.answerId, input.answerId),
						eq(answerVariant.locale, input.locale),
						eq(answerVariant.normalized, normalized),
						eq(answerVariant.source, 'agent')
					)
				);
			return none;
		}
		if (input.outcome === 'rejected_answer') return none;

		await ctx.db
			.delete(answerGap)
			.where(and(eq(answerGap.locale, input.locale), eq(answerGap.normalized, normalized)));
		if (input.question.length > VARIANT_QUESTION_MAX) return none;
		const canonical = await ctx.db
			.select({ question: answerTranslation.question })
			.from(answerTranslation)
			.where(
				and(
					eq(answerTranslation.answerId, input.answerId),
					eq(answerTranslation.locale, input.locale)
				)
			);
		if (canonical.some((row) => normalizeQuestion(row.question) === normalized)) return none;
		// At the cap the outcome still counts; only the phrasing is not kept. An
		// outcome is a signal an agent may send for every question it meets, and
		// refusing it would lose the signal to protect a list that is full.
		if ((await countAnswerVariants(ctx.db, input.answerId)) >= VARIANTS_MAX) return none;
		const variantAdded = await addAnswerVariant(ctx.db, {
			answerId: input.answerId,
			locale: input.locale,
			question: input.question,
			normalized,
			source
		});
		return { id: outcome!.id, variantAdded };
	},
	// An id that names no answer is the foreign key's refusal, said as one.
	foreignKeyFields: { answer_outcome_answer_id_answer_id_fk: 'answerId' }
});

export const reportAnswerGapOp = defineOperation({
	name: 'answers.report_gap',
	title: 'Report answer gap',
	summary:
		'Report a questionnaire question the library had no answer for. The same question (regardless of case, spacing and a trailing question mark) is counted, not listed again, so staff see which gaps recur.',
	role: 'contributor',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ locale: z.string().min(1), question: textField(QUESTION_MAX).trim().min(1) }),
	output: z.object({ id: z.string(), count: z.number() }),
	run: async (ctx, input) => {
		enabledLocale(input.locale);
		const normalized = normalizeQuestion(input.question);
		if (!normalized) throw new OpError('invalid', { field: 'question', detail: 'required' });
		const [gap] = await ctx.db
			.insert(answerGap)
			.values({ locale: input.locale, question: input.question, normalized })
			.onConflictDoUpdate({
				target: [answerGap.locale, answerGap.normalized],
				set: { count: sql`${answerGap.count} + 1`, lastAt: sql`now()` }
			})
			.returning({ id: answerGap.id, count: answerGap.count });
		return gap!;
	}
});

export const dismissAnswerGapOp = defineOperation({
	name: 'answers.dismiss_gap',
	title: 'Dismiss answer gap',
	summary:
		'Remove a reported gap, because it is answered elsewhere or not worth answering. Asking the question again reports it anew.',
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid() }),
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		const removed = await ctx.db
			.delete(answerGap)
			.where(eq(answerGap.id, input.id))
			.returning({ id: answerGap.id });
		if (removed.length === 0) throw new OpError('not_found');
		return { deleted: true as const };
	}
});

export const listAnswerGapsOp = defineOperation({
	name: 'answers.list_gaps',
	title: 'List answer gaps',
	summary:
		'The questionnaire questions the library had no answer for, most often asked first (then most recently), at most 200.',
	role: 'approver',
	scope: 'content:read',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(
		z.object({
			id: z.string(),
			locale: z.string(),
			question: z.string(),
			count: z.number(),
			firstAt: z.string(),
			lastAt: z.string()
		})
	),
	run: async (ctx) => {
		const rows = await ctx.db
			.select()
			.from(answerGap)
			.orderBy(desc(answerGap.count), desc(answerGap.lastAt), answerGap.id)
			.limit(200);
		return rows.map((row) => ({
			id: row.id,
			locale: row.locale,
			question: row.question,
			count: row.count,
			firstAt: row.firstAt.toISOString(),
			lastAt: row.lastAt.toISOString()
		}));
	}
});

export const setAnswerTranslations = defineOperation({
	name: 'answers.set_translations',
	title: 'Set answer translations',
	summary: `Write an FAQ answer's question and answer per locale; both are required in a locale you send. ${NOT_REMOVABLE} When an admin has put answers under review, a change to a published one waits for your person.`,
	role: 'approver',
	scope: 'content:write',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: answerAdmin,
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({ slug: answer.slug, published: answer.published, updatedAt: answer.updatedAt })
			.from(answer)
			.where(eq(answer.id, input.id));
		if (!row) return null;
		await readTranslationChange(ctx.db, input, TRANSLATED);
		return { ...row, label: named(await questionsOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	review: { type: 'answers', when: (_input, current) => !!current?.published },
	describe: (input, current, locale) =>
		reviewedText(
			m.pending_item_answer_published({ label: current?.label ?? input.id }, { locale }),
			readTranslationInput(input.translations, TRANSLATED).keys(),
			locale
		),
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		const values = await readTranslationChange(ctx.db, input, TRANSLATED);
		await writeAnswerTranslations(ctx.db, input.id, answerTexts(values));
		const shape = await adminShape(ctx, input.id);
		await recordEvent(ctx.db, {
			action: translationAction('answer'),
			...audited(ctx, input.id),
			meta: {
				name: auditName(shape.questions),
				locales: [...values.keys()]
			}
		});
		return shape;
	}
});

export const deleteAnswerOp = defineOperation({
	name: 'answers.delete',
	title: 'Delete answer',
	summary:
		'Delete an FAQ answer and its translations. Deleting a published one waits for your person to confirm it.',
	role: 'approver',
	scope: 'content:write',
	strongScope: 'content:publish',
	destructive: true,
	// Deleting a published answer takes it from its readers (see controls.delete).
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({ slug: answer.slug, published: answer.published, updatedAt: answer.updatedAt })
			.from(answer)
			.where(eq(answer.id, input.id))
			// Locked: the runner decides the mode from this in the delete's own
			// transaction, so a publish cannot slip in between.
			.for('update');
		if (!row) return null;
		return { ...row, label: named(await questionsOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	agent: (_input, current) => (current?.published ? 'confirm' : 'allowed'),
	describe: (input, current, locale) =>
		m.pending_delete(
			{ item: m.pending_item_answer_published({ label: current?.label ?? input.id }, { locale }) },
			{ locale }
		),
	pin: pinUpdatedAt,
	input: deleteInput,
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		if (input.expectedUpdatedAt) {
			await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		}
		// Read before the row goes: the event names what was deleted, as it read.
		const name = auditName(await questionsOf(ctx.db, input.id));
		if (!(await deleteAnswer(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'answer.deleted',
			...audited(ctx, input.id),
			// Nothing to say about an unnamed item nobody confirmed: no meta, as before names.
			meta: name || ctx.confirmation ? { name, ...ctx.confirmation } : undefined
		});
		return { deleted: true as const };
	}
});

const CONFLICTS_SHOWN = 50;

/** The advisory lock `answers.import` runs under; no job is named so. */
const IMPORT_LOCK = 'op:answers.import';

/**
 * How often the import chooses again for slugs taken under it. Each try reads
 * the slugs anew, so only a writer creating answers faster than that could
 * exhaust it; then the import fails whole rather than loop.
 */
const SLUG_ATTEMPTS = 5;

/** Two answers are the same answer when they differ only in whitespace. */
const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

export const importAnswersOp = defineOperation({
	name: 'answers.import',
	title: 'Import questionnaire answers',
	summary: `Import rows of a past questionnaire (question and answer, up to ${IMPORT_ROWS_MAX}) as unpublished draft answers in a category, at a tier (default request), in one locale. A row whose question the library already has is never overwritten: it is a duplicate when the answer is the same, a conflict when it differs, and the conflicts are listed. With dryRun nothing is written and the result is what a real run would give.`,
	role: 'approver',
	scope: 'content:write',
	// Everything it creates is unpublished, which is the same reason
	// answers.create needs no confirmation.
	agent: 'allowed',
	foreignKeyFields: { answer_category_id_answer_category_id_fk: 'categoryId' },
	input: z.object({
		categoryId: z.string().uuid(),
		locale: z.string().min(1),
		tier: z.enum(ANSWER_TIERS).default('request'),
		rows: z
			.array(
				z.object({
					row: z.number().int(),
					// A NUL from a csv would otherwise reach Postgres as a 22021 fault.
					question: textField(QUESTION_MAX),
					answer: textField(TRANSLATION_MAX)
				})
			)
			.min(1)
			.max(IMPORT_ROWS_MAX),
		dryRun: z.boolean()
	}),
	output: z.object({
		created: z.number(),
		duplicate: z.number(),
		conflict: z.number(),
		empty: z.number(),
		conflicts: z.array(z.object({ row: z.number(), answerId: z.string(), slug: z.string() }))
	}),
	run: async (ctx, input) => {
		enabledLocale(input.locale);
		const [category] = await ctx.db
			.select({ id: answerCategory.id })
			.from(answerCategory)
			.where(eq(answerCategory.id, input.categoryId));
		// Checked for a dry run too: it must refuse what a real run would.
		if (!category) throw new OpError('invalid', { field: 'categoryId', detail: 'not found' });

		// One import at a time, until it commits: a second (a double submit of the
		// form, say) then reads the first's answers below as the library's and
		// counts them as duplicates, rather than creating each answer again.
		if (!input.dryRun) {
			await ctx.db.execute(sql`SELECT pg_advisory_xact_lock(${lockKey(IMPORT_LOCK)})`);
		}

		// What the library already says in this locale, by normalised question:
		// canonical questions and variants alike, each as the answer they lead to.
		// The answer's text is read later, for the answers a row collides with.
		const known = new Map<string, string>();
		const canonical = await ctx.db
			.select({ answerId: answerTranslation.answerId, question: answerTranslation.question })
			.from(answerTranslation)
			.where(eq(answerTranslation.locale, input.locale));
		for (const row of canonical) known.set(normalizeQuestion(row.question), row.answerId);
		const variants = await ctx.db
			.select({ answerId: answerVariant.answerId, normalized: answerVariant.normalized })
			.from(answerVariant)
			.where(eq(answerVariant.locale, input.locale));
		// A canonical question names its own answer, not one it is a variant of.
		for (const row of variants) {
			if (!known.has(row.normalized)) known.set(row.normalized, row.answerId);
		}

		const result = { created: 0, duplicate: 0, conflict: 0, empty: 0 };
		const fresh: { question: string; answer: string }[] = [];
		const colliding: { row: number; answerId: string; text: string }[] = [];
		const seen = new Set<string>();

		for (const row of input.rows) {
			const question = row.question.trim();
			const text = row.answer.trim();
			const normalized = normalizeQuestion(question);
			if (!normalized || !text) {
				result.empty++;
				continue;
			}
			if (seen.has(normalized)) {
				result.duplicate++;
				continue;
			}
			seen.add(normalized);

			const answerId = known.get(normalized);
			if (answerId) colliding.push({ row: row.row, answerId, text });
			else fresh.push({ question, answer: text });
		}

		// A collision is a duplicate when the library says the same, whitespace
		// aside, and a conflict when it says something else (or nothing in this
		// locale, for an answer found by a variant).
		const texts = new Map(
			colliding.length === 0
				? []
				: (
						await ctx.db
							.select({ answerId: answerTranslation.answerId, text: answerTranslation.answer })
							.from(answerTranslation)
							.where(
								and(
									eq(answerTranslation.locale, input.locale),
									inArray(answerTranslation.answerId, [
										...new Set(colliding.map((item) => item.answerId))
									])
								)
							)
					).map((row) => [row.answerId, row.text])
		);
		// Named after the loop, in one read for every conflict listed.
		const conflicts: { row: number; answerId: string }[] = [];
		for (const item of colliding) {
			if (collapse(texts.get(item.answerId) ?? '') === collapse(item.text)) {
				result.duplicate++;
				continue;
			}
			result.conflict++;
			if (conflicts.length < CONFLICTS_SHOWN) {
				conflicts.push({ row: item.row, answerId: item.answerId });
			}
		}

		result.created = fresh.length;
		if (!input.dryRun && fresh.length > 0) {
			// Made from the row's own question: the translation is in `locale`,
			// which need not be the default one `createSlug` would read. A
			// question with no letters in it (all CJK, say) still needs an address.
			// A slug another transaction took after it was read (an answer created
			// meanwhile) is chosen again from a fresh read, which sees it.
			const made: { slug: string; question: string; id: string }[] = [];
			let pending = fresh;
			for (let attempt = 0; pending.length > 0; attempt++) {
				if (attempt === SLUG_ATTEMPTS) throw new Error('answers.import: no free slugs');
				const nextSlug = await slugAllocator(ctx.db, answer.slug);
				const items = pending.map((item) => ({
					...item,
					slug: nextSlug(slugFrom(item.question) || 'imported-answer')
				}));
				const ids = await createAnswersWithText(ctx.db, {
					categoryId: input.categoryId,
					tier: input.tier,
					locale: input.locale,
					items
				});
				for (const item of items) {
					const id = ids.get(item.slug);
					if (id) made.push({ slug: item.slug, question: item.question, id });
				}
				pending = items.filter((item) => !ids.has(item.slug));
			}
			await recordEvents(
				ctx.db,
				made.map((item) => ({
					action: 'answer.created',
					...audited(ctx, item.id),
					meta: {
						slug: item.slug,
						// Bounded like every audit name (a cell can hold 2000 characters).
						name: auditName({ [input.locale]: item.question }),
						categoryId: input.categoryId,
						tier: input.tier,
						imported: true
					}
				}))
			);
		}
		const found =
			conflicts.length === 0
				? []
				: await ctx.db
						.select({ id: answer.id, slug: answer.slug })
						.from(answer)
						.where(inArray(answer.id, [...new Set(conflicts.map((item) => item.answerId))]));
		const slugs = new Map(found.map((row) => [row.id, row.slug]));
		return {
			...result,
			conflicts: conflicts.map((item) => ({ ...item, slug: slugs.get(item.answerId) ?? '' }))
		};
	}
});

export const ANSWER_OPERATIONS = [
	listAnswers,
	getAnswer,
	searchAnswersOp,
	recordAnswerOutcomeOp,
	reportAnswerGapOp,
	dismissAnswerGapOp,
	listAnswerGapsOp,
	createAnswerOp,
	importAnswersOp,
	updateAnswerOp,
	reorderAnswersOp,
	markAnswerReviewed,
	setAnswerAutoSend,
	setAnswerTranslations,
	addAnswerVariantOp,
	deleteAnswerVariantOp,
	setAnswerReferencesOp,
	setAnswerFrameworkRefsOp,
	deleteAnswerOp
];
