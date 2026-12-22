import { error } from '@sveltejs/kit';
import { count, inArray } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { subjectHistory } from '../audit/subject-names';
import { nameOf } from '../../admin/names';
import { getConfig } from '../config';
import type { CategoryStore } from '../content/categories';
import type { Db } from '../db';

export interface CategoryPageRow {
	id: string;
	slug: string;
	updatedAt: Date;
	names: Record<string, string>;
	descriptions: Record<string, string>;
	held: number;
}

export async function categoryRows(
	db: Db,
	store: CategoryStore,
	holds: PgColumn
): Promise<CategoryPageRow[]> {
	const rows = await store.list(db);
	if (rows.length === 0) return [];
	const counts = await db
		.select({ id: holds, n: count() })
		.from(holds.table)
		.where(
			inArray(
				holds,
				rows.map((row) => row.id)
			)
		)
		.groupBy(holds);
	const held = new Map(counts.map((row) => [row.id as string, row.n]));
	return rows.map((row) => ({
		id: row.id,
		slug: row.slug,
		updatedAt: row.updatedAt,
		names: row.names,
		descriptions: Object.fromEntries(
			row.translations.flatMap((t) => (t.description ? [[t.locale, t.description]] : []))
		),
		held: held.get(row.id) ?? 0
	}));
}

export async function categoryEditor(
	db: Db,
	store: CategoryStore,
	holds: PgColumn,
	subjectType: string,
	id: string,
	locale: string
) {
	const [rows, history] = await Promise.all([
		categoryRows(db, store, holds),
		subjectHistory(db, subjectType, id)
	]);
	const category = rows.find((candidate) => candidate.id === id);
	if (!category) error(404, 'Not found');
	const name = nameOf(category.names, locale, getConfig().defaultLocale) ?? category.slug;
	return { category, name, history };
}
