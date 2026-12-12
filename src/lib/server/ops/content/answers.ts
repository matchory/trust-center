import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { ANSWER_VISIBILITIES } from '../../../content-types';
import { resolveMetaAction, translationAction } from '../../admin/actions';
import { recordEvent } from '../../audit';
import {
	createAnswer,
	deleteAnswer,
	getAnswerForAdmin,
	listAnswersForAdmin,
	setAnswerTranslation,
	updateAnswer
} from '../../content/answers';
import type { Db } from '../../db';
import { answer, answerTranslation } from '../../db/schema';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	auditName,
	createSlug,
	deleteInput,
	expectedUpdatedAt,
	lockCurrent,
	named,
	namesOf,
	pinUpdatedAt,
	positionField,
	readTranslationInput,
	SHORT_TEXT_MAX,
	textField,
	translationsInput,
	withIsoUpdatedAt
} from './shared';

/**
 * The FAQ editor's actions as operations (operations spec §Operations), one
 * to one with `admin/faq/*`. An answer is public when its visibility is
 * `public`; that is the change an agent must have confirmed.
 */

const answerAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	category: z.string(),
	visibility: z.enum(ANSWER_VISIBILITIES),
	position: z.number(),
	translations: z.array(z.object({ locale: z.string(), question: z.string(), answer: z.string() })),
	questions: z.record(z.string(), z.string()),
	updatedAt: z.string()
});

const byId = z.object({ id: z.string().uuid() });

async function adminShape(db: Db, id: string) {
	const row = await getAnswerForAdmin(db, id);
	if (!row) throw new OpError('not_found');
	return withIsoUpdatedAt(row);
}

/** An answer's question per locale: the name a person reads it by. */
const questionsOf = (db: Db, id: string) =>
	namesOf(
		db,
		answerTranslation,
		answerTranslation.answerId,
		answerTranslation.locale,
		answerTranslation.question,
		id
	);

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

export const listAnswers = defineOperation({
	name: 'answers.list',
	title: 'List answers',
	summary: 'List every FAQ answer, public or internal, with its translations.',
	role: 'approver',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(answerAdmin),
	run: async (ctx) => (await listAnswersForAdmin(ctx.db)).map(withIsoUpdatedAt)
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
	run: async (ctx, input) => adminShape(ctx.db, input.id)
});

export const createAnswerOp = defineOperation({
	name: 'answers.create',
	title: 'Create answer',
	summary:
		'Create an internal FAQ answer in a category, with its question and answer per locale. Without a slug, one is made from the question in the default locale.',
	role: 'approver',
	// An answer starts internal (the console's create form offers no
	// visibility), so creating one needs nobody's confirmation.
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({
		slug: slugField.optional(),
		category: textField(SHORT_TEXT_MAX).trim().min(1),
		translations: translationsInput.optional()
	}),
	output: answerAdmin,
	run: async (ctx, input) => {
		const values = readTranslationInput(input.translations ?? {}, TRANSLATED);
		const questions = Object.fromEntries(
			[...values].map(([locale, entry]) => [locale, entry.question!])
		);
		const slug = await createSlug(ctx.db, answer, answer.slug, input.slug, auditName(questions));
		const id = await createAnswer(ctx.db, { slug, category: input.category });
		await writeTranslations(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'answer.created',
			...audited(ctx, id),
			meta: { slug, name: auditName(questions), category: input.category }
		});
		return adminShape(ctx.db, id);
	}
});

export const updateAnswerOp = defineOperation({
	name: 'answers.update',
	title: 'Update answer',
	summary: "Change an FAQ answer's slug, category, visibility (public or internal) and position.",
	role: 'approver',
	uniqueField: 'slug',
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		slug: slugField,
		category: textField(SHORT_TEXT_MAX).trim().min(1),
		visibility: z.enum(ANSWER_VISIBILITIES),
		position: positionField
	}),
	output: answerAdmin,
	// Making an answer public or internal is a person's decision, and what they
	// confirm must be exactly that: a change of visibility that also rewrites
	// the answer is refused (see controls.update).
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({
				slug: answer.slug,
				category: answer.category,
				visibility: answer.visibility,
				position: answer.position,
				updatedAt: answer.updatedAt
			})
			.from(answer)
			.where(eq(answer.id, input.id));
		if (!row) return null;
		return { ...row, label: named(await questionsOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	agent: (input, current) => {
		if (!current || (input.visibility === 'public') === (current.visibility === 'public')) {
			return 'allowed';
		}
		if (
			input.slug !== current.slug ||
			input.category !== current.category ||
			input.position !== current.position
		) {
			throw new OpError('invalid', {
				field: 'visibility',
				detail:
					'changing visibility must change nothing else; save the other changes first, then ask for the visibility change alone'
			});
		}
		return 'confirm';
	},
	describe: (input, current) =>
		`${input.visibility === 'public' ? 'Publish' : 'Withdraw'} the FAQ answer ${current?.label ?? input.slug}`,
	// A change that waits is pinned to the version it was described from, and a
	// stale one is a conflict at once rather than a request that fails later.
	pin: pinUpdatedAt,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, answer, input.id, input.expectedUpdatedAt);
		const { id } = input;
		const meta = {
			slug: input.slug,
			category: input.category,
			visibility: input.visibility,
			position: input.position
		};
		await updateAnswer(ctx.db, id, meta);
		await recordEvent(ctx.db, {
			action: resolveMetaAction('answer', meta, (data) => data.visibility === 'public'),
			...audited(ctx, id),
			meta: {
				...meta,
				name: auditName(await questionsOf(ctx.db, id)),
				...(ctx.confirmedVia && { confirmedVia: ctx.confirmedVia })
			}
		});
		return adminShape(ctx.db, id);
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
		await writeTranslations(ctx.db, input.id, values);
		await updateAnswer(ctx.db, input.id, {});
		await recordEvent(ctx.db, {
			action: translationAction('answer'),
			...audited(ctx, input.id),
			meta: {
				name: auditName(await questionsOf(ctx.db, input.id)),
				locales: [...values.keys()]
			}
		});
		return adminShape(ctx.db, input.id);
	}
});

export const deleteAnswerOp = defineOperation({
	name: 'answers.delete',
	title: 'Delete answer',
	summary:
		'Delete an FAQ answer and its translations. Deleting a public one waits for your person to confirm it.',
	role: 'approver',
	destructive: true,
	// Deleting a public answer takes it off the portal (see controls.delete).
	current: async (ctx, input) => {
		const [row] = await ctx.db
			.select({ slug: answer.slug, visibility: answer.visibility, updatedAt: answer.updatedAt })
			.from(answer)
			.where(eq(answer.id, input.id))
			// Locked: the runner decides the mode from this in the delete's own
			// transaction, so a publish cannot slip in between.
			.for('update');
		if (!row) return null;
		return { ...row, label: named(await questionsOf(ctx.db, input.id), ctx.locale, row.slug) };
	},
	agent: (_input, current) => (current?.visibility === 'public' ? 'confirm' : 'allowed'),
	describe: (input, current) => `Delete the public FAQ answer ${current?.label ?? input.id}`,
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

export const ANSWER_OPERATIONS = [
	listAnswers,
	getAnswer,
	createAnswerOp,
	updateAnswerOp,
	setAnswerTranslations,
	deleteAnswerOp
];
