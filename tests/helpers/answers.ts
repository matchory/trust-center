import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { answer, answerCategory, answerCategoryTranslation } from '../../src/lib/server/db/schema';
import type { Db } from '../../src/lib/server/db';

/**
 * An answer category of the calling file's own, named in both compiled
 * locales unless `names` says otherwise: the FAQ draws no heading for a
 * category without a name, so an answer under an unnamed one would be missing
 * from the page for that reason alone. The slug is unique per call unless the
 * caller fixes it, so the caller deletes exactly its own, with
 * `deleteAnswerCategories`.
 */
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

/**
 * Deletes the categories and, first, the answers they hold:
 * `answer.category_id` is `RESTRICT`, so a category goes only once it is empty.
 */
export async function deleteAnswerCategories(db: Db, ids: string[]): Promise<void> {
	if (ids.length === 0) return;
	await db.delete(answer).where(inArray(answer.categoryId, ids));
	await db.delete(answerCategory).where(inArray(answerCategory.id, ids));
}
