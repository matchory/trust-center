import { randomUUID } from 'node:crypto';
import { answerCategory, answerCategoryTranslation } from '../../src/lib/server/db/schema';
import type { Db } from '../../src/lib/server/db';

/**
 * An answer category of the calling file's own, named in both compiled
 * locales: the FAQ draws no heading for a category without a name, so an
 * answer under an unnamed one would be missing from the page for that reason
 * alone. The slug is unique per call, so the caller deletes exactly its own
 * (after its answers: `answer.category_id` is `RESTRICT`).
 */
export async function insertAnswerCategory(db: Db, base = 'category'): Promise<string> {
	const [row] = await db
		.insert(answerCategory)
		.values({ slug: `${base}-${randomUUID().slice(0, 8)}` })
		.returning({ id: answerCategory.id });
	await db.insert(answerCategoryTranslation).values(
		(['de', 'en'] as const).map((locale) => ({
			categoryId: row!.id,
			locale,
			name: `${base} (${locale})`
		}))
	);
	return row!.id;
}
