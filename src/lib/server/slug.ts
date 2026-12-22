import { eq, like, or } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { Db } from './db';

export const slugField = z
	.string()
	.trim()
	.max(200)
	.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const COMBINING = /[\u0300-\u036f]/g;
const SLUG_FROM_MAX = 80;

export function slugFrom(text: string): string {
	const slug = text
		.normalize('NFKD')
		.replace(COMBINING, '')
		.replace(/ß/g, 'ss')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	if (slug.length <= SLUG_FROM_MAX) return slug;
	const cut = slug.slice(0, SLUG_FROM_MAX + 1);
	const end = cut.lastIndexOf('-');
	return (end > 0 ? cut.slice(0, end) : slug.slice(0, SLUG_FROM_MAX)).replace(/-+$/, '');
}

export async function freeSlug(db: Db, column: PgColumn, base: string) {
	const rows = await db
		.select({ slug: column })
		.from(column.table as PgTable)
		.where(or(eq(column, base), like(column, `${base}-%`)));
	const taken = new Set(rows.map((row) => row.slug as string));
	if (!taken.has(base)) return base;
	for (let n = 2; ; n++) {
		const candidate = `${base}-${n}`;
		if (!taken.has(candidate)) return candidate;
	}
}

export async function slugAllocator(db: Db, column: PgColumn): Promise<(base: string) => string> {
	const rows = await db.select({ slug: column }).from(column.table as PgTable);
	const taken = new Set(rows.map((row) => row.slug as string));
	return (base) => {
		let candidate = base;
		for (let n = 2; taken.has(candidate); n++) candidate = `${base}-${n}`;
		taken.add(candidate);
		return candidate;
	};
}
