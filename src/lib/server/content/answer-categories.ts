import { asc } from 'drizzle-orm';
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
