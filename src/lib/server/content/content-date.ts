import { sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

/** Moves `column` to `now` only when a value visitors see differs from the stored one. */
export function contentDate(
	column: PgColumn,
	now: Date,
	values: readonly (readonly [PgColumn, unknown])[]
): SQL | undefined {
	const changed = values
		.filter(([, value]) => value !== undefined)
		.map(([field, value]) => sql`${field} IS DISTINCT FROM ${sql.param(value, field)}`);
	if (changed.length === 0) return undefined;
	return sql`CASE WHEN ${sql.join(changed, sql` OR `)} THEN ${sql.param(now, column)} ELSE ${column} END`;
}
