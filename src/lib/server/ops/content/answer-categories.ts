import { z } from 'zod';
import { recordEvent } from '../../audit';
import { getConfig } from '../../config';
import {
	createAnswerCategory,
	deleteAnswerCategory,
	listAnswerCategories,
	setAnswerCategoryTranslation,
	updateAnswerCategory
} from '../../content/answer-categories';
import type { Db } from '../../db';
import { pgErrorCode } from '../../db/errors';
import { answerCategory, answerCategoryTranslation } from '../../db/schema';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	auditName,
	createSlug,
	expectedUpdatedAt,
	lockCurrent,
	namesFromInput,
	namesOf,
	positionField,
	readTranslationInput,
	translationsInput,
	withIsoUpdatedAt
} from './shared';

/**
 * The FAQ categories page's actions as operations (operations spec
 * §Operations), one to one with `admin/faq/categories`, so their audit events
 * are the console's events. A category has no published state, so every
 * operation is open to an agent; what nobody may do is delete a category that
 * still holds answers.
 */

const categoryAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	position: z.number(),
	names: z.record(z.string(), z.string()),
	updatedAt: z.string()
});

async function adminShape(db: Db, id: string) {
	const row = (await listAnswerCategories(db)).find((category) => category.id === id);
	if (!row) throw new OpError('not_found');
	return withIsoUpdatedAt(row);
}

/** The audit fields every event of an operation carries besides its meta. */
const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'answer_category',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

/** A category's name per locale: what a person reads it by. */
const namesOfCategory = (db: Db, id: string) =>
	namesOf(db, answerCategoryTranslation.categoryId, answerCategoryTranslation.name, id);

/** A locale with an empty name is skipped; one with a name is written. */
const readNames = (translations: Record<string, Record<string, string>>) =>
	readTranslationInput(translations, { required: ['name'] });

/**
 * A category with no name in the default locale is hidden by the portal's FAQ
 * for every visitor whose language it has no name in either, and with no name
 * at all its published answers are listed nowhere — while presence and search
 * still count them. Refused here rather than given a fallback heading on the
 * portal, so the portal predicates stay as they are. An update is refused the
 * same way, so the default-locale name can never be emptied.
 */
async function writeNames(db: Db, id: string, values: ReturnType<typeof readNames>) {
	const { defaultLocale } = getConfig();
	if (!values.has(defaultLocale)) {
		throw new OpError('invalid', {
			field: 'name',
			locale: defaultLocale,
			detail: 'a name in the default locale is required'
		});
	}
	for (const [locale, entry] of values) {
		await setAnswerCategoryTranslation(db, id, locale, { name: entry.name! });
	}
}

const names = { translations: translationsInput };

export const listAnswerCategoriesOp = defineOperation({
	name: 'answer_categories.list',
	title: 'List FAQ categories',
	summary: 'List every FAQ category with its names per locale.',
	role: 'approver',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(categoryAdmin),
	run: async (ctx) => (await listAnswerCategories(ctx.db)).map(withIsoUpdatedAt)
});

export const createAnswerCategoryOp = defineOperation({
	name: 'answer_categories.create',
	title: 'Create FAQ category',
	summary:
		'Create a FAQ category. A name in the default locale is required; a locale with an empty name is skipped. Without a slug, one is made from the name in the default locale.',
	role: 'approver',
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({ slug: slugField.optional(), position: positionField.default(0), ...names }),
	output: categoryAdmin,
	run: async (ctx, input) => {
		const values = readNames(input.translations);
		const name = auditName(namesFromInput(values, 'name'));
		const slug = await createSlug(ctx.db, answerCategory.slug, input.slug, name);
		const id = await createAnswerCategory(ctx.db, { slug, position: input.position });
		await writeNames(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'answer_category.created',
			...audited(ctx, id),
			meta: { slug, name }
		});
		return adminShape(ctx.db, id);
	}
});

export const updateAnswerCategoryOp = defineOperation({
	name: 'answer_categories.update',
	title: 'Update FAQ category',
	summary:
		"Change a FAQ category's position and names. A name in the default locale is required; a locale with an empty name is skipped and a locale left out is unchanged.",
	role: 'approver',
	agent: 'allowed',
	input: z.object({
		id: z.string().uuid(),
		expectedUpdatedAt,
		// Omitted is unchanged: the console's form has no position input.
		position: positionField.optional(),
		...names
	}),
	output: categoryAdmin,
	run: async (ctx, input) => {
		await lockCurrent(ctx.db, answerCategory, input.id, input.expectedUpdatedAt);
		await updateAnswerCategory(ctx.db, input.id, {
			...(input.position !== undefined && { position: input.position })
		});
		await writeNames(ctx.db, input.id, readNames(input.translations));
		const shape = await adminShape(ctx.db, input.id);
		await recordEvent(ctx.db, {
			action: 'answer_category.updated',
			...audited(ctx, input.id),
			meta: { name: auditName(shape.names) }
		});
		return shape;
	}
});

export const deleteAnswerCategoryOp = defineOperation({
	name: 'answer_categories.delete',
	title: 'Delete FAQ category',
	summary: 'Delete an empty FAQ category. A category that still holds answers is refused.',
	role: 'approver',
	destructive: true,
	agent: 'allowed',
	input: z.object({ id: z.string().uuid() }),
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		// Read before the row goes: the event names what was deleted, as it read.
		const name = auditName(await namesOfCategory(ctx.db, input.id));
		// `answer.category_id` is RESTRICT: the database refuses a category that
		// still holds answers, as 23001 (an explicit RESTRICT) or 23503, like
		// `deleteGroup`. Said here as the field, so the form names it.
		let deleted: boolean;
		try {
			deleted = await deleteAnswerCategory(ctx.db, input.id);
		} catch (cause) {
			const code = pgErrorCode(cause);
			if (code === '23001' || code === '23503') {
				throw new OpError('precondition', { field: 'id', detail: 'category has answers' });
			}
			throw cause;
		}
		// Only a row that went is recorded: the log is append-only.
		if (!deleted) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'answer_category.deleted',
			...audited(ctx, input.id),
			meta: name ? { name } : undefined
		});
		return { deleted: true as const };
	}
});

export const ANSWER_CATEGORY_OPERATIONS = [
	listAnswerCategoriesOp,
	createAnswerCategoryOp,
	updateAnswerCategoryOp,
	deleteAnswerCategoryOp
];
