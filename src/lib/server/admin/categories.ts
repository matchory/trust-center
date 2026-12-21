import { error } from '@sveltejs/kit';
import { count, inArray } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { queryEvents } from '../audit';
import { auditHistory } from '../audit/subject-names';
import type { CategoryStore } from '../content/categories';
import type { Db } from '../db';

/**
 * What the console's category pages (control groups, document and FAQ
 * categories) read: each row with how many items it holds, which is what
 * decides whether it can be deleted and what the delete sentence says.
 */
export interface CategoryPageRow {
	id: string;
	slug: string;
	updatedAt: Date;
	names: Record<string, string>;
	/** Locale → description; only a control group has them. */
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

/** One row for its editor, with its recent history; a missing one is a 404. */
export async function categoryEditor(
	db: Db,
	store: CategoryStore,
	holds: PgColumn,
	subjectType: string,
	id: string
) {
	const row = (await categoryRows(db, store, holds)).find((candidate) => candidate.id === id);
	if (!row) error(404, 'Not found');
	const events = await queryEvents(db, { subjectType, subjectId: id, limit: 5 });
	// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
	return { category: row, history: await auditHistory(db, events) };
}
