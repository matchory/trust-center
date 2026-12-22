import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { answer, answerCategory, answerCategoryTranslation } from '../../src/lib/server/db/schema';
import type { Db } from '../../src/lib/server/db';

export async function insertAnswerCategory(
	db: Db,
	base = 'category',
	options: { slug?: string; position?: number; names?: Record<string, string> } = {}
): Promise<string> {
	const names = options.names ?? { de: `${base} (de)`, en: `${base} (en)` };
	const [row] = await db
		.insert(answerCategory)
		.values({
			slug: options.slug ?? `${base}-${randomUUID().slice(0, 8)}`,
			position: options.position
		})
		.returning({ id: answerCategory.id });
	await db
		.insert(answerCategoryTranslation)
		.values(Object.entries(names).map(([locale, name]) => ({ categoryId: row!.id, locale, name })));
	return row!.id;
}

/** Answers first: `answer.category_id` is RESTRICT. */
export async function deleteAnswerCategories(db: Db, ids: string[]): Promise<void> {
	if (ids.length === 0) return;
	await db.delete(answer).where(inArray(answer.categoryId, ids));
	await db.delete(answerCategory).where(inArray(answerCategory.id, ids));
}
