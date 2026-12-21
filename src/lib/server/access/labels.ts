import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { domainLabel, label } from '../db/schema';
import { recordEvent, type StaffAct } from '../audit';
import { pgErrorCode } from '../db/errors';
import { candidatePatterns, patternMatches } from './rules';
import type { Db } from '../db';

/**
 * A key an operator types and a CRM sends. Lowercase, no spaces and no dots: it
 * travels in a JSON body and appears in `meta`, and a key that needs quoting or
 * escaping in either is a key somebody will get wrong once.
 */
export const LABEL_KEY = /^[a-z0-9][a-z0-9_-]*$/;

/** Thrown when a label a rule depends on is deleted. Mirrors `ScopeGroupInUse`. */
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

export async function createLabel(db: Db, input: LabelInput, by: StaffAct): Promise<string> {
	return db.transaction(async (tx) => {
		const [row] = await tx.insert(label).values(input).returning({ id: label.id });
		if (!row) throw new Error('failed to create label');

		await recordEvent(tx, {
			action: 'label.created',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'label',
			subjectId: row.id,
			ip: by.ip,
			ua: by.ua,
			meta: { key: input.key }
		});
		return row.id;
	});
}

/**
 * The refusal is the database's, not this function's: `access_rule
 * .required_label_id` is `ON DELETE RESTRICT`, so a rule depending on the label
 * makes the DELETE fail. Catching it here rather than counting rules first is
 * what makes the refusal free of a race — spec §9 asks for the same shape
 * `ScopeGroupInUse` already uses.
 *
 * Both 23001 and 23503 are matched, for the reason `deleteGroup` matches both:
 * Postgres reports an explicit ON DELETE RESTRICT as 23001, not 23503 (23503 is
 * what NO ACTION raises), and `required_label_id` declares RESTRICT explicitly.
 *
 * Facts carrying the label cascade and are not a refusal: a fact is state a CRM
 * re-asserts, a rule is policy an operator wrote.
 *
 * Returns false when nothing was deleted, and records nothing then: the log
 * forbids DELETE, so a `label.deleted` event for a stale id or a
 * double-submitted form is permanent noise in a record that cannot be corrected.
 */
export async function deleteLabel(db: Db, id: string, by: StaffAct): Promise<boolean> {
	try {
		return await db.transaction(async (tx) => {
			const deleted = await tx.delete(label).where(eq(label.id, id)).returning({ id: label.id });
			if (deleted.length === 0) return false;

			await recordEvent(tx, {
				action: 'label.deleted',
				actor: { type: 'staff', id: by.staffId },
				subjectType: 'label',
				subjectId: id,
				ip: by.ip,
				ua: by.ua
			});
			return true;
		});
	} catch (cause) {
		const code = pgErrorCode(cause);
		if (code === '23001' || code === '23503') {
			throw new LabelInUse('an access rule still requires this label', { cause });
		}
		throw cause;
	}
}

/**
 * Key → id, for the keys that exist. A key the map does not carry is one the
 * API must refuse with a 422 rather than create (spec §4): an implicit create
 * would mint a label nobody authorised, and would make token scoping
 * meaningless because every token could reach every label by naming a new one.
 */
export async function labelsByKey(db: Db, keys: readonly string[]): Promise<Map<string, string>> {
	if (keys.length === 0) return new Map();

	const rows = await db
		.select({ id: label.id, key: label.key })
		.from(label)
		.where(inArray(label.key, [...keys]));

	return new Map(rows.map((row) => [row.key, row.id]));
}

/**
 * Every label asserted for a domain, read on the verification path.
 *
 * Matching happens in `patternMatches` rather than in SQL, deliberately: the
 * wildcard rule — a leading `*.` matching any non-empty subdomain prefix, with
 * the bare domain not matching its own wildcard — exists once, in `rules.ts`
 * (spec §5.1). A `LIKE` in the query would be a second implementation of it,
 * and the two would drift on exactly the case §12.1 warns about.
 *
 * The query only narrows: it reads the rows whose pattern is one of
 * `candidatePatterns(domain)`, an equality list the
 * `domain_label_pattern_label_unique` index answers, and every row it returns
 * still goes through `patternMatches`. Reading the table whole cost a scan of
 * every fact a CRM had asserted on each verification (backlog
 * `LABELS-FULL-SCAN`).
 */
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
