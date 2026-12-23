import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '../db';

type Ordered = PgTable & { id: PgColumn; position: PgColumn };

/**
 * One statement writes the rows in scan order, not in the order given: without every row locked
 * beforehand, two of these can deadlock.
 */
export async function writeOrder(
	db: Db,
	table: Ordered,
	ids: readonly string[],
	within?: SQL
): Promise<void> {
	if (ids.length === 0) return;
	const place = sql`array_position(${sql.param([...ids])}::uuid[], ${table.id})`;
	await db
		.update(table)
		.set({ position: sql`${place} - 1` })
		.where(and(sql`${table.id} = ANY(${sql.param([...ids])}::uuid[])`, within));
}

/**
 * The place after the last one, among the rows of a parent where there is one. Capped, as a client
 * could once store the largest integer, and one more would refuse every new row.
 */
export const lastPosition = (position: PgColumn, parent?: PgColumn, parentId?: string) =>
	sql<number>`(SELECT least(coalesce(max(${position}), -1), 2147483646) + 1 FROM ${position.table}${
		parent ? sql` WHERE ${eq(parent, parentId)}` : sql``
	})`;

/** A row moved to another parent goes last there; any other keeps its place. */
export const positionAfterMove = (position: PgColumn, parent: PgColumn, parentId: string) =>
	sql<number>`CASE WHEN ${parent} IS DISTINCT FROM ${sql.param(parentId, parent)} THEN ${lastPosition(position, parent, parentId)} ELSE ${position} END`;
