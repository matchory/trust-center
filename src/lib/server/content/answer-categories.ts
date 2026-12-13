import { asc, eq } from 'drizzle-orm';
import { groupByKey } from '../collections';
import type { Db } from '../db';
import { answerCategory, answerCategoryTranslation } from '../db/schema';

export interface AdminAnswerCategory {
	id: string;
	slug: string;
	position: number;
	names: Record<string, string>;
	updatedAt: Date;
}

export async function listAnswerCategories(db: Db): Promise<AdminAnswerCategory[]> {
	const rows = await db
		.select()
		.from(answerCategory)
		.orderBy(asc(answerCategory.position), asc(answerCategory.slug));
	if (rows.length === 0) return [];

	const names = await db.select().from(answerCategoryTranslation);
	const byCategory = groupByKey(names, (row) => row.categoryId);

	return rows.map((row) => ({
		id: row.id,
		slug: row.slug,
		position: row.position,
		names: Object.fromEntries((byCategory.get(row.id) ?? []).map((n) => [n.locale, n.name])),
		updatedAt: row.updatedAt
	}));
}

export async function createAnswerCategory(
	db: Db,
	input: { slug: string; position?: number }
): Promise<string> {
	const [row] = await db
		.insert(answerCategory)
		.values({ slug: input.slug, position: input.position ?? 0 })
		.returning({ id: answerCategory.id });

	if (!row) throw new Error('failed to insert answer category');
	return row.id;
}

export async function updateAnswerCategory(
	db: Db,
	id: string,
	input: Partial<{ slug: string; position: number }>
): Promise<boolean> {
	const changed = await db
		.update(answerCategory)
		.set({ ...input, updatedAt: new Date() })
		.where(eq(answerCategory.id, id))
		.returning({ id: answerCategory.id });
	return changed.length > 0;
}

export async function setAnswerCategoryTranslation(
	db: Db,
	categoryId: string,
	locale: string,
	values: { name: string }
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx
			.insert(answerCategoryTranslation)
			.values({ categoryId, locale, ...values })
			.onConflictDoUpdate({
				target: [answerCategoryTranslation.categoryId, answerCategoryTranslation.locale],
				set: values
			});
		// A translation edit is an edit of the category: the version a caller saw is stale after it.
		await tx
			.update(answerCategory)
			.set({ updatedAt: new Date() })
			.where(eq(answerCategory.id, categoryId));
	});
}

/**
 * `answer.category_id` is RESTRICT, so a category that still holds answers
 * cannot go; the caller maps that refusal (Postgres reports it as 23001).
 */
export async function deleteAnswerCategory(db: Db, id: string): Promise<boolean> {
	const gone = await db
		.delete(answerCategory)
		.where(eq(answerCategory.id, id))
		.returning({ id: answerCategory.id });
	return gone.length > 0;
}
