import { sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

/**
 * Whether the owner has a translation a page could pick: the visitor's locale
 * or the default one, the same two `pickTranslation` tries. Every public list
 * drops a row that has neither, so a query that must agree with a list (the
 * search, a section's presence) needs this beside the list's predicate.
 */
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
