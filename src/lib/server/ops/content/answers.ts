import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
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
import { recordEvent } from '../../audit';
import { MATCHED_ON, searchLibrary } from '../../content/answer-library';
import {
	type AdminAnswer,
	addAnswerVariant,
	createAnswer,
	deleteAnswerVariant,
	missingReferenceTargets,
	setAnswerFrameworkRefs,
	setAnswerReferences,
	deleteAnswer,
	getAnswerForAdmin,
	listAnswersForAdmin,
	setAnswerTranslation,
	updateAnswer
} from '../../content/answers';
import type { Db } from '../../db';
import {
	answer,
	answerGap,
	answerCategory,
	answerOutcome,
	answerTranslation,
	answerVariant
} from '../../db/schema';
import { IMPORT_ROWS_MAX } from '../../answers/sheet';
import { freeSlug, slugField, slugFrom } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { getConfig } from '../../config';
import { OpError } from '../errors';
import {
	ANSWER_REFERENCES_MAX,
	auditName,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	FRAMEWORK_REFS_MAX,
	lockCurrent,
	named,
	namesFromInput,
	namesOf,
	pinUpdatedAt,
	positionField,
	QUESTION_MAX,
	readTranslationInput,
	textField,
	TRANSLATION_MAX,
	translationsInput,
	VARIANT_QUESTION_MAX,
	VARIANTS_MAX,
	withIsoUpdatedAt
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

const TRANSLATED = { required: ['question', 'answer'] } as const;

async function writeTranslations(
	db: Db,
	id: string,
	values: Map<string, Record<string, string | null>>
) {
	for (const [locale, entry] of values) {
		await setAnswerTranslation(db, id, locale, {
			question: entry.question!,
			answer: entry.answer!
		});
	}
}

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
		throw new OpError('invalid', { locale, detail: `locale ${locale} is not enabled` });
	}
}

/** Who wrote a variant or an outcome: an agent through its grant, else the person. */
const sourceOf = (ctx: OpContext) => (ctx.actor.via.kind === 'oauth' ? 'agent' : 'staff');

/** A set with each key once, the later item kept where the first one stood. */
const dedupeBy = <T>(items: T[], key: (item: T) => string): T[] => [
	...new Map(items.map((item) => [key(item), item])).values()
];

export const listAnswers = defineOperation({
	name: 'answers.list',
	title: 'List answers',
	summary: 'List every FAQ answer, published or not, with its translations.',
	role: 'approver',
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
	role: 'approver',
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
		await writeTranslations(ctx.db, id, values);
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
		"Change an FAQ answer's slug, category, published flag, tier, position, owner and review interval (days, 1 to 1095; null for the default). Publishing, withdrawing, changing the tier of a published answer, or changing the review interval of an answer approved for sending without review waits for your person to confirm it, and must be the only change in its call.",
	role: 'approver',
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
		position: positionField,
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
				position: answer.position,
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
			[
				'slug',
				'categoryId',
				'published',
				'tier',
				'position',
				'ownerStaffId',
				'reviewIntervalDays'
			] as const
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
	describe: (input, current) => {
		const label = current?.label ?? input.slug;
		if (current && input.reviewIntervalDays !== current.reviewIntervalDays) {
			// Waits only on an approved answer, and alone (see agent above).
			const every = (days: number | null) =>
				days === null
					? `every ${DEFAULT_REVIEW_INTERVAL_DAYS} days (the default)`
					: `every ${days} days`;
			return `Change how often the FAQ answer ${label} must be reviewed, from ${every(current.reviewIntervalDays)} to ${every(input.reviewIntervalDays)}. It is approved for sending without review, and that approval counts only while its review is not overdue`;
		}
		if (current && input.published === current.published && input.tier !== current.tier) {
			// The sentence a person reads on the Agents page; as for documents.
			if (input.tier === 'public') return `Make the published FAQ answer ${label} public`;
			if (current.tier === 'public') {
				return `Take the published FAQ answer ${label} out of the public tier, to ${input.tier}`;
			}
			return `Move the published FAQ answer ${label} from the ${current.tier} tier to ${input.tier}`;
		}
		if (!input.published) return `Withdraw the FAQ answer ${label}`;
		// Publishing a public-tier answer opens it to every visitor, which the
		// person must be able to tell from the wording alone: an unpublished
		// answer's tier changes without confirmation, so the tier it is published
		// at may be one an agent chose. A publish changes nothing else, so the
		// input's tier is the one it is published at.
		return input.tier === 'public'
			? `Publish the FAQ answer ${label} to every visitor`
			: `Publish the FAQ answer ${label}`;
	},
	// A change that waits is pinned to the version it was described from, and a
	// stale one is a conflict at once rather than a request that fails later.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		const { id } = input;
		const [before] = await ctx.db
			.select({ published: answer.published, tier: answer.tier, categoryId: answer.categoryId })
			.from(answer)
			.where(eq(answer.id, id));
		// What a reader of the answer sees: where it stands, whether it is shown,
		// and to whom. Slug, position, owner and interval are not.
		const contentChanged =
			before!.published !== input.published ||
			before!.tier !== input.tier ||
			before!.categoryId !== input.categoryId;
		const meta = {
			slug: input.slug,
			categoryId: input.categoryId,
			published: input.published,
			tier: input.tier,
			position: input.position,
			ownerStaffId: input.ownerStaffId,
			reviewIntervalDays: input.reviewIntervalDays
		};
		await updateAnswer(ctx.db, id, {
			...meta,
			...(contentChanged && { contentChangedAt: new Date() })
		});
		const shape = await adminShape(ctx, id);
		await recordEvent(ctx.db, {
			action: resolveMetaAction('answer', meta, (d) => d.published && d.tier === 'public'),
			...audited(ctx, id),
			meta: {
				...meta,
				name: auditName(shape.questions),
				...(ctx.confirmedVia && { confirmedVia: ctx.confirmedVia })
			}
		});
		return shape;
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
	title: 'Set answer as reviewed',
	summary:
		'Record that someone has read this FAQ answer and it still holds. It waits for your person to confirm it: a review is a claim made in their name. Editing the text does not count as a review.',
	role: 'approver',
	current: (ctx, input) => stateCurrent(ctx, input.id),
	agent: 'confirm',
	describe: (input, current) => `Mark the FAQ answer ${current?.label ?? input.id} as reviewed`,
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt }),
	output: answerAdmin,
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		await updateAnswer(ctx.db, input.id, {
			reviewedAt: new Date(),
			reviewedByStaffId: ctx.actor.staffId
		});
		const shape = await adminShape(ctx, input.id);
		await recordEvent(ctx.db, {
			action: 'answer.reviewed',
			...audited(ctx, input.id),
			meta: {
				name: auditName(shape.questions),
				...(ctx.confirmedVia && { confirmedVia: ctx.confirmedVia })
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
	current: (ctx, input) => stateCurrent(ctx, input.id),
	agent: (input, current) => {
		if (!current) return 'allowed';
		// Refused before anything waits, so no person is asked to confirm what
		// could never be applied.
		if (input.approved && !current.published) throw UNPUBLISHED_APPROVAL;
		return input.approved === (current.autoSendApprovedAt !== null) ? 'allowed' : 'confirm';
	},
	describe: (input, current) => {
		const label = current?.label ?? input.id;
		return input.approved
			? `Approve the FAQ answer ${label} for sending without review`
			: `Withdraw the approval to send the FAQ answer ${label} without review`;
	},
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, approved: z.boolean() }),
	output: answerAdmin,
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		const [row] = await ctx.db
			.select({ published: answer.published, approvedAt: answer.autoSendApprovedAt })
			.from(answer)
			.where(eq(answer.id, input.id));
		if (input.approved && !row!.published) throw UNPUBLISHED_APPROVAL;
		// Already in that state: nothing is written and, the log being
		// append-only, no event either.
		if (input.approved === (row!.approvedAt !== null)) return adminShape(ctx, input.id);
		await updateAnswer(ctx.db, input.id, {
			autoSendApprovedAt: input.approved ? new Date() : null,
			autoSendApprovedByStaffId: input.approved ? ctx.actor.staffId : null
		});
		const shape = await adminShape(ctx, input.id);
		await recordEvent(ctx.db, {
			action: input.approved ? 'answer.auto_send_approved' : 'answer.auto_send_revoked',
			...audited(ctx, input.id),
			meta: {
				name: auditName(shape.questions),
				...(ctx.confirmedVia && { confirmedVia: ctx.confirmedVia })
			}
		});
		return shape;
	}
});

async function countAnswerVariants(db: Db, answerId: string): Promise<number> {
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
	role: 'approver',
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
	title: 'Create answer outcome',
	summary: `Report what happened to a library answer for one questionnaire question: accepted, edited (used after a change), rejected_match (the answer does not fit this question; it is then left out of search for it until a later accepted or edited outcome, or a phrasing staff add, for the same question) or rejected_answer (it fits but is wrong or out of date). An accepted or edited answer keeps the question as another phrasing of it (while the answer has fewer than ${VARIANTS_MAX}) and closes a reported gap for it.`,
	role: 'approver',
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
		const [outcome] = await ctx.db
			.insert(answerOutcome)
			.values({
				answerId: input.answerId,
				locale: input.locale,
				question: input.question,
				normalized,
				outcome: input.outcome,
				source,
				staffUserId: ctx.actor.staffId
			})
			.returning({ id: answerOutcome.id });
		const none = { id: outcome!.id, variantAdded: false };
		// A question of punctuation alone has no phrasing to keep or gap to close.
		if (!normalized) return none;

		if (input.outcome === 'rejected_match') {
			// Only a phrasing an agent added goes with the rejection: one staff wrote
			// or imported is their claim, and deleting it here would leave no audit
			// event for it. Search leaves the answer out for this question either
			// way, until something later says otherwise (`searchLibrary`).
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
		const [canonical, variants] = await Promise.all([
			ctx.db
				.select({ question: answerTranslation.question })
				.from(answerTranslation)
				.where(
					and(
						eq(answerTranslation.answerId, input.answerId),
						eq(answerTranslation.locale, input.locale)
					)
				),
			countAnswerVariants(ctx.db, input.answerId)
		]);
		if (canonical.some((row) => normalizeQuestion(row.question) === normalized)) return none;
		// At the cap the outcome still counts; only the phrasing is not kept. An
		// outcome is a signal an agent may send for every question it meets, and
		// refusing it would lose the signal to protect a list that is full.
		if (variants >= VARIANTS_MAX) return none;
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
	title: 'Create answer gap',
	summary:
		'Report a questionnaire question the library had no answer for. The same question (regardless of case, spacing and a trailing question mark) is counted, not listed again, so staff see which gaps recur.',
	role: 'approver',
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
	title: 'Delete answer gap',
	summary:
		'Remove a reported gap, because it is answered elsewhere or not worth answering. Asking the question again reports it anew.',
	role: 'approver',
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
	summary:
		"Write an FAQ answer's question and answer per locale; both are required in a locale you send.",
	role: 'approver',
	agent: 'allowed',
	input: z.object({ id: z.string().uuid(), expectedUpdatedAt, translations: translationsInput }),
	output: answerAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		const values = readTranslationInput(input.translations, TRANSLATED);
		// Compared with what is stored before it is written: a save that sends the
		// same text (or no locale at all) is not a change, so it neither moves the
		// portal's "Last updated" nor undoes the review an approval rests on.
		const stored = await ctx.db
			.select({
				locale: answerTranslation.locale,
				question: answerTranslation.question,
				answer: answerTranslation.answer
			})
			.from(answerTranslation)
			.where(eq(answerTranslation.answerId, input.id));
		const before = new Map(stored.map((row) => [row.locale, row]));
		const textChanged = [...values].some(([locale, entry]) => {
			const was = before.get(locale);
			return was?.question !== entry.question || was?.answer !== entry.answer;
		});
		await writeTranslations(ctx.db, input.id, values);
		if (textChanged) {
			const now = new Date();
			await updateAnswer(ctx.db, input.id, { contentChangedAt: now, textChangedAt: now });
		}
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
	describe: (input, current) => `Delete the published FAQ answer ${current?.label ?? input.id}`,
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
			meta:
				name || ctx.confirmedVia
					? { name, ...(ctx.confirmedVia && { confirmedVia: ctx.confirmedVia }) }
					: undefined
		});
		return { deleted: true as const };
	}
});

const CONFLICTS_SHOWN = 50;

/** Two answers are the same answer when they differ only in whitespace. */
const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

export const importAnswersOp = defineOperation({
	name: 'answers.import',
	title: 'Create answers from questionnaire rows',
	summary: `Import rows of a past questionnaire (question and answer, up to ${IMPORT_ROWS_MAX}) as unpublished draft answers in a category, at a tier (default request), in one locale. A row whose question the library already has is never overwritten: it is a duplicate when the answer is the same, a conflict when it differs, and the conflicts are listed. With dryRun nothing is written and the result is what a real run would give.`,
	role: 'approver',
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

		// What the library already says in this locale, by normalised question:
		// canonical questions and variants alike, each as the answer they lead to.
		const known = new Map<string, string>();
		const canonical = await ctx.db
			.select({
				answerId: answerTranslation.answerId,
				question: answerTranslation.question,
				text: answerTranslation.answer
			})
			.from(answerTranslation)
			.where(eq(answerTranslation.locale, input.locale));
		const texts = new Map(canonical.map((row) => [row.answerId, row.text]));
		for (const row of canonical) known.set(normalizeQuestion(row.question), row.answerId);
		const variants = await ctx.db
			.select({ answerId: answerVariant.answerId, normalized: answerVariant.normalized })
			.from(answerVariant)
			.where(eq(answerVariant.locale, input.locale));
		for (const row of variants) known.set(row.normalized, row.answerId);

		const result = {
			created: 0,
			duplicate: 0,
			conflict: 0,
			empty: 0,
			conflicts: [] as { row: number; answerId: string; slug: string }[]
		};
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
			if (answerId) {
				if (collapse(texts.get(answerId) ?? '') === collapse(text)) {
					result.duplicate++;
					continue;
				}
				result.conflict++;
				// Named after the loop, in one read for every conflict listed.
				if (result.conflicts.length < CONFLICTS_SHOWN) {
					result.conflicts.push({ row: row.row, answerId, slug: '' });
				}
				continue;
			}

			result.created++;
			if (input.dryRun) continue;
			// Made from the row's own question: the translation is in `locale`,
			// which need not be the default one `createSlug` would read. A
			// question with no letters in it (all CJK, say) still needs an address.
			const slug = await freeSlug(ctx.db, answer.slug, slugFrom(question) || 'imported-answer');
			const id = await createAnswer(ctx.db, {
				slug,
				categoryId: input.categoryId,
				tier: input.tier
			});
			await setAnswerTranslation(ctx.db, id, input.locale, { question, answer: text });
			await recordEvent(ctx.db, {
				action: 'answer.created',
				...audited(ctx, id),
				meta: {
					slug,
					// Bounded like every audit name (a cell can hold 2000 characters).
					name: auditName({ [input.locale]: question }),
					categoryId: input.categoryId,
					tier: input.tier,
					imported: true
				}
			});
		}
		if (result.conflicts.length > 0) {
			const found = await ctx.db
				.select({ id: answer.id, slug: answer.slug })
				.from(answer)
				.where(inArray(answer.id, [...new Set(result.conflicts.map((item) => item.answerId))]));
			const slugs = new Map(found.map((row) => [row.id, row.slug]));
			for (const item of result.conflicts) item.slug = slugs.get(item.answerId) ?? '';
		}
		return result;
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
	markAnswerReviewed,
	setAnswerAutoSend,
	setAnswerTranslations,
	addAnswerVariantOp,
	deleteAnswerVariantOp,
	setAnswerReferencesOp,
	setAnswerFrameworkRefsOp,
	deleteAnswerOp
];
