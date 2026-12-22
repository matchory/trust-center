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
