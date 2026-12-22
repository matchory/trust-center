import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { domainLabel, label } from '../db/schema';
import { pgErrorCode } from '../db/errors';
import { candidatePatterns, patternMatches } from './rules';
import type { Db } from '../db';

export const LABEL_KEY = /^[a-z0-9][a-z0-9_-]*$/;

export class LabelInUse extends Error {}

export const labelSchema = z.object({
	key: z.string().trim().toLowerCase().max(50).regex(LABEL_KEY),
	description: z
		.string()
		.trim()
		.max(500)
		.transform((value) => value || null)
		.nullable()
});

export type LabelInput = z.output<typeof labelSchema>;

export interface LabelRow {
	id: string;
	key: string;
	description: string | null;
	createdAt: Date;
}

export async function listLabels(db: Db): Promise<LabelRow[]> {
	return db.select().from(label).orderBy(asc(label.key));
}

export async function createLabel(db: Db, input: LabelInput): Promise<string> {
	const [row] = await db.insert(label).values(input).returning({ id: label.id });
	if (!row) throw new Error('failed to create label');

	return row.id;
}

export async function deleteLabel(db: Db, id: string): Promise<boolean> {
	try {
		const deleted = await db.delete(label).where(eq(label.id, id)).returning({ id: label.id });
		return deleted.length > 0;
	} catch (cause) {
		const code = pgErrorCode(cause);
		if (code === '23001' || code === '23503') {
			throw new LabelInUse('an access rule still requires this label', { cause });
		}
		throw cause;
	}
}

/** Refuse a missing key, never create it: a token could reach any label by naming a new one. */
export async function labelsByKey(db: Db, keys: readonly string[]): Promise<Map<string, string>> {
	if (keys.length === 0) return new Map();

	const rows = await db
		.select({ id: label.id, key: label.key })
		.from(label)
		.where(inArray(label.key, [...keys]));

	return new Map(rows.map((row) => [row.key, row.id]));
}

/** The query only narrows; `patternMatches` decides, so the wildcard rule exists once. */
export async function labelIdsForDomain(db: Db, domain: string): Promise<string[]> {
	const candidates = candidatePatterns(domain);
	if (candidates.length === 0) return [];

	const rows = await db
		.select({ pattern: domainLabel.pattern, labelId: domainLabel.labelId })
		.from(domainLabel)
		.where(inArray(domainLabel.pattern, candidates));

	return [
		...new Set(rows.filter((row) => patternMatches(row.pattern, domain)).map((row) => row.labelId))
	];
}
