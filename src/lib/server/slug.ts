import { eq, like, or } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { Db } from './db';

/**
 * A slug as every editor accepts it: lower-case letters and digits in runs
 * joined by single hyphens. It is part of a URL and of an element id on the
 * portal (`#document-<slug>`), so nothing that needs escaping in either is
 * admitted. One schema, because a slug valid on one content type's form and
 * refused on another's is a rule nobody chose.
 *
 * Bounded, because a slug is also what names a record in the sentence a person
 * confirms an agent's request by, and in every list: 200 characters is far
 * past any slug a person would type and short enough to read.
 */
export const slugField = z
	.string()
	.trim()
	.max(200)
	.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** Combining marks, left behind once NFKD has split a letter from its accent. */
const COMBINING = /[\u0300-\u036f]/g;
const SLUG_FROM_MAX = 80;

/**
 * The web address a name suggests: what a create fills in when the person gave
 * a name and no address, so nobody has to invent a slug to make something.
 * Accents are dropped rather than the letter (`Größe` reads `grosse`, not
 * `gr-e`), and a long name is cut at a hyphen, because an address that ends
 * mid-word reads as a typo. Empty when nothing in the text can be part of an
 * address; the caller decides what that means.
 */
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

/**
 * `base`, or the first of `base-2`, `base-3`… that no row of the table holds.
 * Two items may share a name; they may not share an address, and a create that
 * failed on a name someone else chose first would be asking the person to
 * invent the slug after all. A concurrent create can still take the same one
 * between this read and the insert: the unique index refuses it as a conflict
 * on `slug`, which is the honest answer to a race this rare.
 */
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

/**
 * `freeSlug` for many slugs at once: the column is read once, and every slug
 * handed out is taken for the next, so two rows of one import with the same
 * base get `base` and `base-2` without a read between them.
 */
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
