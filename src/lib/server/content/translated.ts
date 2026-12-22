import { sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

export function hasTranslation(
	table: PgTable,
	foreignKey: PgColumn,
	locale: PgColumn,
	owner: PgColumn,
	input: { locale: string; defaultLocale: string }
): SQL {
	return sql`EXISTS (
		SELECT 1 FROM ${table}
		WHERE ${foreignKey} = ${owner} AND ${locale} IN (${input.locale}, ${input.defaultLocale})
	)`;
}
