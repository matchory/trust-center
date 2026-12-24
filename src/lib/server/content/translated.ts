import { inArray, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

/** `foreignKey` is the translation table's column that names the row, `owner` the row's own id. */
export function hasTranslation(
	foreignKey: PgColumn,
	owner: PgColumn,
	locales: readonly string[]
): SQL {
	const { locale } = foreignKey.table as PgTable & { locale: PgColumn };
	return sql`EXISTS (
		SELECT 1 FROM ${foreignKey.table}
		WHERE ${foreignKey} = ${owner} AND ${inArray(locale, [...locales])}
	)`;
}

/** The value per locale. `foreignKey` and `owner` as in `hasTranslation`. */
export function translatedNames(foreignKey: PgColumn, value: PgColumn, owner: PgColumn) {
	const { locale } = foreignKey.table as PgTable & { locale: PgColumn };
	return sql<Record<string, string> | null>`(
		SELECT jsonb_object_agg(${locale}, ${value}) FROM ${foreignKey.table} WHERE ${foreignKey} = ${owner}
	)`;
}
