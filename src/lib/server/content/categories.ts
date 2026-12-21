import { asc, eq, sql } from 'drizzle-orm';
import { groupByKey } from '../collections';
import type { Db } from '../db';
import {
	answerCategory,
	answerCategoryTranslation,
	controlGroup,
	controlGroupTranslation,
	documentCategory,
	documentCategoryTranslation
} from '../db/schema';

/**
 * FAQ categories, document categories and control groups are one shape: a
 * slug, a position and a name per locale (a control group's also a
 * description). This is their one implementation, so a fix to how one is
 * written reaches all three. Each content module keeps its own exported names
 * over it.
 */
export type CategoryTable = typeof answerCategory | typeof documentCategory | typeof controlGroup;
type TranslationTable =
	| typeof answerCategoryTranslation
	| typeof documentCategoryTranslation
	| typeof controlGroupTranslation;

export interface CategoryRow {
	id: string;
	slug: string;
	position: number;
	updatedAt: Date;
	names: Record<string, string>;
	translations: { locale: string; name: string; description: string | null }[];
}

export interface CategoryStore {
	table: CategoryTable;
	translations: TranslationTable;
	/** The translation table's column naming the category. */
	key: typeof answerCategoryTranslation.categoryId;
	list(db: Db): Promise<CategoryRow[]>;
	/** Without a position, the new row goes after every other. */
	create(db: Db, input: { slug: string; position?: number }): Promise<string>;
	update(db: Db, id: string, input: Partial<{ slug: string; position: number }>): Promise<boolean>;
	/**
	 * Writes `position = index` for each id. It does not touch `updatedAt`: the
	 * order is the list's, not a change to any one row, so an editor open on one
	 * is not made stale by somebody dragging the list.
	 */
	reorder(db: Db, ids: readonly string[]): Promise<void>;
	setTranslation(
		db: Db,
		id: string,
		locale: string,
		values: { name: string; description?: string | null }
	): Promise<void>;
	/** Whether the row existed. What it holds is the caller's to check first. */
	delete(db: Db, id: string): Promise<boolean>;
}

function categoryStore(spec: {
	table: CategoryTable;
	translations: TranslationTable;
	/** The translation table's foreign key, by its property name. */
	key: 'categoryId' | 'groupId';
	/** Only a control group's translations have one. */
	description: boolean;
}): CategoryStore {
	// The three tables share these columns by name; typed as one of them so a
	// query builder over the union need not be spelled out three times.
	const table = spec.table as typeof answerCategory;
	const translations = spec.translations as typeof answerCategoryTranslation;
	const key = (
		spec.translations as unknown as Record<string, typeof answerCategoryTranslation.categoryId>
	)[spec.key]!;
	const description = (spec.translations as typeof controlGroupTranslation).description;

	return {
		table: spec.table,
		translations: spec.translations,
		key,

		async list(db) {
			const rows = await db.select().from(table).orderBy(asc(table.position), asc(table.slug));
			if (rows.length === 0) return [];

			const names = await db
				.select({
					id: key,
					locale: translations.locale,
					name: translations.name,
					...(spec.description && { description })
				})
				.from(translations);
			const byCategory = groupByKey(names, (row) => row.id);

			return rows.map((row) => {
				const mine = byCategory.get(row.id) ?? [];
				return {
					id: row.id,
					slug: row.slug,
					position: row.position,
					updatedAt: row.updatedAt,
					names: Object.fromEntries(mine.map((name) => [name.locale, name.name])),
					translations: mine.map((name) => ({
						locale: name.locale,
						name: name.name,
						description: (name as { description?: string | null }).description ?? null
					}))
				};
			});
		},

		async create(db, input) {
			const [row] = await db
				.insert(table)
				.values({
					slug: input.slug,
					position:
						input.position ?? sql`(SELECT coalesce(max(${table.position}) + 1, 0) FROM ${table})`
				})
				.returning({ id: table.id });

			if (!row) throw new Error('failed to insert a category');
			return row.id;
		},

		async update(db, id, input) {
			const changed = await db
				.update(table)
				.set({ ...input, updatedAt: new Date() })
				.where(eq(table.id, id))
				.returning({ id: table.id });
			return changed.length > 0;
		},

		async reorder(db, ids) {
			for (const [position, id] of ids.entries()) {
				await db.update(table).set({ position }).where(eq(table.id, id));
			}
		},

		async setTranslation(db, id, locale, values) {
			const set = {
				name: values.name,
				...(spec.description && { description: values.description ?? null })
			};
			await db.transaction(async (tx) => {
				await tx
					.insert(translations)
					.values({ [spec.key]: id, locale, ...set } as typeof translations.$inferInsert)
					.onConflictDoUpdate({ target: [key, translations.locale], set });
				// A translation edit is an edit of the category: the version a caller saw is stale after it.
				await tx.update(table).set({ updatedAt: new Date() }).where(eq(table.id, id));
			});
		},

		async delete(db, id) {
			const gone = await db.delete(table).where(eq(table.id, id)).returning({ id: table.id });
			return gone.length > 0;
		}
	};
}

export const answerCategories = categoryStore({
	table: answerCategory,
	translations: answerCategoryTranslation,
	key: 'categoryId',
	description: false
});

export const documentCategories = categoryStore({
	table: documentCategory,
	translations: documentCategoryTranslation,
	key: 'categoryId',
	description: false
});

export const controlGroups = categoryStore({
	table: controlGroup,
	translations: controlGroupTranslation,
	key: 'groupId',
	description: true
});
