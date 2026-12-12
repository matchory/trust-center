import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { recordEvent } from '../../audit';
import { getConfig } from '../../config';
import {
	createCategory,
	deleteCategory,
	listCategories,
	setCategoryTranslation,
	updateCategory
} from '../../content/documents';
import type { Db } from '../../db';
import { document, documentCategory, documentCategoryTranslation } from '../../db/schema';
import { slugField } from '../../slug';
import { actorToAudit, defineOperation, type OpContext } from '../define';
import { OpError } from '../errors';
import {
	auditName,
	createSlug,
	expectedUpdatedAt,
	lockCurrent,
	namesOf,
	positionField,
	readTranslationInput,
	translationsInput,
	withIsoUpdatedAt
} from './shared';

/**
 * The document categories page's actions as operations (operations spec
 * §Operations), one to one with `admin/documents/categories`, so their audit
 * events are the console's events. A category has no published state, so every
 * operation is open to an agent; what nobody may do is delete a category that
 * still holds documents.
 */

const categoryAdmin = z.object({
	id: z.string(),
	slug: z.string(),
	position: z.number(),
	names: z.record(z.string(), z.string()),
	updatedAt: z.string()
});

async function adminShape(db: Db, id: string) {
	const row = (await listCategories(db)).find((category) => category.id === id);
	if (!row) throw new OpError('not_found');
	return withIsoUpdatedAt(row);
}

/** The audit fields every event of an operation carries besides its meta. */
const audited = (ctx: OpContext, id: string) => ({
	actor: actorToAudit(ctx.actor),
	subjectType: 'document_category',
	subjectId: id,
	ip: ctx.ip,
	ua: ctx.ua
});

/** A category's name per locale: what a person reads it by. */
const namesOfCategory = (db: Db, id: string) =>
	namesOf(
		db,
		documentCategoryTranslation,
		documentCategoryTranslation.categoryId,
		documentCategoryTranslation.locale,
		documentCategoryTranslation.name,
		id
	);

/** A locale with an empty name is skipped; one with a name is written. */
const readNames = (translations: Record<string, Record<string, string>>) =>
	readTranslationInput(translations, { required: ['name'] });

/**
 * A category with no name in the default locale is skipped by the portal's
 * document list for every visitor whose language it has no name in either, and
 * with no name at all its published documents are listed nowhere — while the
 * request page still offers them. Refused here rather than given a fallback
 * heading on the portal, so the portal predicates stay as they are.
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
		await setCategoryTranslation(db, id, locale, { name: entry.name! });
	}
}

const names = { translations: translationsInput };

export const listDocumentCategoriesOp = defineOperation({
	name: 'document_categories.list',
	title: 'List document categories',
	summary: 'List every document category with its names per locale.',
	role: 'approver',
	readOnly: true,
	agent: 'allowed',
	input: z.object({}),
	output: z.array(categoryAdmin),
	run: async (ctx) => (await listCategories(ctx.db)).map(withIsoUpdatedAt)
});

export const createDocumentCategoryOp = defineOperation({
	name: 'document_categories.create',
	title: 'Create document category',
	summary:
		'Create a document category. A name in the default locale is required; a locale with an empty name is skipped. Without a slug, one is made from the name in the default locale.',
	role: 'approver',
	agent: 'allowed',
	uniqueField: 'slug',
	input: z.object({ slug: slugField.optional(), position: positionField.default(0), ...names }),
	output: categoryAdmin,
	run: async (ctx, input) => {
		const values = readNames(input.translations);
		const name = auditName(
			Object.fromEntries([...values].map(([locale, entry]) => [locale, entry.name!]))
		);
		const slug = await createSlug(
			ctx.db,
			documentCategory,
			documentCategory.slug,
			input.slug,
			name
		);
		const id = await createCategory(ctx.db, { slug, position: input.position });
		await writeNames(ctx.db, id, values);
		await recordEvent(ctx.db, {
			action: 'document_category.created',
			...audited(ctx, id),
			meta: { slug, name }
		});
		return adminShape(ctx.db, id);
	}
});

export const updateDocumentCategoryOp = defineOperation({
	name: 'document_categories.update',
	title: 'Update document category',
	summary:
		"Change a document category's position and names. A name in the default locale is required; a locale with an empty name is skipped and a locale left out is unchanged.",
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
		await lockCurrent(ctx.db, documentCategory, input.id, input.expectedUpdatedAt);
		await updateCategory(ctx.db, input.id, {
			...(input.position !== undefined && { position: input.position })
		});
		await writeNames(ctx.db, input.id, readNames(input.translations));
		await recordEvent(ctx.db, {
			action: 'document_category.updated',
			...audited(ctx, input.id),
			meta: { name: auditName(await namesOfCategory(ctx.db, input.id)) }
		});
		return adminShape(ctx.db, input.id);
	}
});

export const deleteDocumentCategoryOp = defineOperation({
	name: 'document_categories.delete',
	title: 'Delete document category',
	summary: 'Delete an empty document category. A category that still holds documents is refused.',
	role: 'approver',
	destructive: true,
	agent: 'allowed',
	input: z.object({ id: z.string().uuid() }),
	output: z.object({ deleted: z.literal(true) }),
	run: async (ctx, input) => {
		// `document.category_id` cascades, so deleting a non-empty category would
		// destroy its documents, published ones included, orphan their stored
		// files and write no `document.deleted` events. The category row is locked
		// first: inserting a document takes a key-share lock on it, so one cannot
		// arrive between the check and the delete.
		const [row] = await ctx.db
			.select({ id: documentCategory.id })
			.from(documentCategory)
			.where(eq(documentCategory.id, input.id))
			.for('update');
		if (!row) throw new OpError('not_found');

		const [held] = await ctx.db
			.select({ id: document.id })
			.from(document)
			.where(eq(document.categoryId, input.id))
			.limit(1);
		if (held) {
			throw new OpError('precondition', { field: 'id', detail: 'category has documents' });
		}

		// Read before the row goes: the event names what was deleted, as it read.
		const name = auditName(await namesOfCategory(ctx.db, input.id));
		// Only a row that went is recorded: the log is append-only.
		if (!(await deleteCategory(ctx.db, input.id))) throw new OpError('not_found');
		await recordEvent(ctx.db, {
			action: 'document_category.deleted',
			...audited(ctx, input.id),
			meta: name ? { name } : undefined
		});
		return { deleted: true as const };
	}
});

export const DOCUMENT_CATEGORY_OPERATIONS = [
	listDocumentCategoriesOp,
	createDocumentCategoryOp,
	updateDocumentCategoryOp,
	deleteDocumentCategoryOp
];
