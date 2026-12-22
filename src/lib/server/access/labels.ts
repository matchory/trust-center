import { asc, count, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { accessRule, domainLabel, label } from '../db/schema';
import { pgErrorCode } from '../db/errors';
import { freeSlug, slugFrom } from '../slug';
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

const LABEL_KEY_MAX = 50;

const description = z
	.string()
	.trim()
	.max(500)
	.transform((value) => value || null)
	.nullable();

/**
 * A label is created from its name, as everything staff name is. The key is
 * made from the name when none is given, and is still the operator's to set:
 * it is the contract a CRM sends, so an existing integration's key can be
 * typed exactly.
 */
export const labelSchema = z
	.object({
		name: z.string().trim().min(1).max(200),
		key: z
			.string()
			.trim()
			.toLowerCase()
			.max(LABEL_KEY_MAX)
			.transform((value) => value || null)
			.nullable(),
		description
	})
	.transform((input) => ({
		...input,
		key: input.key ?? slugFrom(input.name).slice(0, LABEL_KEY_MAX).replace(/-+$/, '')
	}))
	.pipe(
		z.object({
			name: z.string(),
			key: z.string().regex(LABEL_KEY),
			description: z.string().nullable()
		})
	);

/** A label's name and description; the key never changes once a CRM may send it. */
export const labelUpdateSchema = z.object({
	name: z.string().trim().min(1).max(200),
	description
});

export type LabelInput = z.output<typeof labelSchema>;

export interface LabelRow {
	id: string;
	key: string;
	name: string;
	description: string | null;
	createdAt: Date;
}

export async function listLabels(db: Db): Promise<LabelRow[]> {
	return db.select().from(label).orderBy(asc(label.name), asc(label.key));
}

/** A label made outside the console (a fixture, a seed) without a name is named by its key. */
export async function createLabel(
	db: Db,
	input: Omit<LabelInput, 'name'> & { name?: string }
): Promise<string> {
	const [row] = await db
		.insert(label)
		.values({ ...input, name: input.name ?? input.key })
		.returning({ id: label.id });
	if (!row) throw new Error('failed to create label');

	return row.id;
}

/** How often a derived key is tried again after losing a race for it. */
const DERIVED_KEY_ATTEMPTS = 5;

/**
 * Creates a label whose key was made from its name: the key, or the next free
 * one (`-2`, `-3`). Another create can take that key between the read and the
 * insert. The person never typed it, so rather than being told it is taken,
 * they get the next one, read again now that the winner has committed.
 *
 * Each try has a transaction of its own, which inside a caller's is a
 * savepoint: a refused insert ends that one and leaves the caller's usable.
 */
export async function createLabelFromName(
	db: Db,
	input: LabelInput
): Promise<{ id: string; key: string }> {
	// Room for a suffix within the key's bound.
	const base = input.key.slice(0, LABEL_KEY_MAX - 3).replace(/-+$/, '');
	for (let attempt = 1; ; attempt++) {
		const key = await freeSlug(db, label.key, base);
		try {
			return { id: await db.transaction((tx) => createLabel(tx, { ...input, key })), key };
		} catch (cause) {
			if (pgErrorCode(cause) !== '23505' || attempt === DERIVED_KEY_ATTEMPTS) throw cause;
		}
	}
}

/**
 * Per label, how many access rules require it and how many facts carry it:
 * what a delete is blocked by (a rule restricts it) and what it takes with it
 * (facts cascade).
 */
export async function labelUsage(
	db: Db
): Promise<{ rules: Map<string, number>; facts: Map<string, number> }> {
	const [rules, facts] = await Promise.all([
		db
			.select({ id: accessRule.requiredLabelId, n: count() })
			.from(accessRule)
			.groupBy(accessRule.requiredLabelId),
		db
			.select({ id: domainLabel.labelId, n: count() })
			.from(domainLabel)
			.groupBy(domainLabel.labelId)
	]);
	return {
		rules: new Map(rules.flatMap((row) => (row.id ? [[row.id, row.n] as const] : []))),
		facts: new Map(facts.map((row) => [row.id, row.n] as const))
	};
}

export async function getLabel(db: Db, id: string): Promise<LabelRow | null> {
	const [row] = await db.select().from(label).where(eq(label.id, id));
	return row ?? null;
}

/** A text as a form posts it back: line breaks become CRLF on the way. */
const asPosted = (value: string | null) => (value ?? '').replace(/\r\n/g, '\n');

/**
 * Saves a label over the values its editor loaded, and answers the row, or why
 * not. A label has no version column, so what the page showed is the
 * condition: a save that would undo somebody else's is refused, and one that
 * finds the same values again undoes nothing and is `unchanged`. Read under
 * the row's lock; the caller's transaction holds it until the event is written.
 */
export async function updateLabel(
	db: Db,
	id: string,
	input: z.output<typeof labelUpdateSchema>,
	loaded: { name: string; description: string | null }
): Promise<LabelRow | 'missing' | 'stale' | 'unchanged'> {
	const [row] = await db.select().from(label).where(eq(label.id, id)).for('update');
	if (!row) return 'missing';
	if (
		asPosted(row.name) !== asPosted(loaded.name) ||
		asPosted(row.description) !== asPosted(loaded.description)
	) {
		return 'stale';
	}
	// Nothing differs: no write, and the caller records nothing, since the log
	// is append-only and a `label.updated` for no update cannot be taken back.
	if (
		asPosted(row.name) === asPosted(input.name) &&
		asPosted(row.description) === asPosted(input.description)
	) {
		return 'unchanged';
	}
	await db.update(label).set(input).where(eq(label.id, id));
	return { ...row, ...input };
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
 * Returns false when nothing was deleted, for the reason `revokeToken` and
 * `deleteFact` return the same: the log forbids DELETE, so a `label.deleted`
 * event for a stale id or a double-submitted form is permanent noise in a
 * record that cannot be corrected.
 */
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
