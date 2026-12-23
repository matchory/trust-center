import { asc, count, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { recordEvent, type StaffAct } from '../audit';
import { LABEL_DESCRIPTION_MAX } from '../../admin/labels';
import { accessRule, domainLabel, label } from '../db/schema';
import { pgErrorCode } from '../db/errors';
import { toLf } from '../http/read-form';
import { freeSlug, slugFrom } from '../slug';
import { candidatePatterns, patternMatches } from './rules';
import type { Db } from '../db';

export const LABEL_KEY = /^[a-z0-9][a-z0-9_-]*$/;

export class LabelInUse extends Error {}

const LABEL_KEY_MAX = 50;

const description = z
	.string()
	.trim()
	.max(LABEL_DESCRIPTION_MAX)
	.transform((value) => value || null)
	.nullable();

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

/** Without the key: a CRM sends it, so it never changes. */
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

export async function createLabel(
	db: Db,
	input: Omit<LabelInput, 'name'> & { name?: string },
	by: StaffAct
): Promise<string> {
	const name = input.name ?? input.key;
	return db.transaction(async (tx) => {
		const [row] = await tx
			.insert(label)
			.values({ ...input, name })
			.returning({ id: label.id });
		if (!row) throw new Error('failed to create label');

		await recordEvent(tx, {
			action: 'label.created',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'label',
			subjectId: row.id,
			ip: by.ip,
			ua: by.ua,
			meta: { key: input.key, name }
		});
		return row.id;
	});
}

const DERIVED_KEY_ATTEMPTS = 5;

/**
 * Retries when another create takes the key first. Each try's transaction is a savepoint inside
 * a caller's, so a refused insert leaves the caller's usable.
 */
export async function createLabelFromName(
	db: Db,
	input: LabelInput,
	by: StaffAct
): Promise<{ id: string; key: string }> {
	// Room for a `-N` suffix.
	const base = input.key.slice(0, LABEL_KEY_MAX - 3).replace(/-+$/, '');
	for (let attempt = 1; ; attempt++) {
		const key = await freeSlug(db, label.key, base);
		try {
			return { id: await db.transaction((tx) => createLabel(tx, { ...input, key }, by)), key };
		} catch (cause) {
			if (pgErrorCode(cause) !== '23505' || attempt === DERIVED_KEY_ATTEMPTS) throw cause;
		}
	}
}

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

const asPosted = (value: string | null) => toLf(value ?? '');

/** A label has no version column, so the values its editor loaded are the save's condition. */
export async function updateLabel(
	db: Db,
	id: string,
	input: z.output<typeof labelUpdateSchema>,
	loaded: { name: string; description: string | null },
	by: StaffAct
): Promise<'saved' | 'missing' | 'stale'> {
	return db.transaction(async (tx) => {
		const [row] = await tx.select().from(label).where(eq(label.id, id)).for('update');
		if (!row) return 'missing';
		if (
			asPosted(row.name) !== asPosted(loaded.name) ||
			asPosted(row.description) !== asPosted(loaded.description)
		) {
			return 'stale';
		}
		if (
			asPosted(row.name) === asPosted(input.name) &&
			asPosted(row.description) === asPosted(input.description)
		) {
			return 'saved';
		}
		await tx.update(label).set(input).where(eq(label.id, id));
		await recordEvent(tx, {
			action: 'label.updated',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'label',
			subjectId: id,
			ip: by.ip,
			ua: by.ua,
			meta: { key: row.key, name: input.name }
		});
		return 'saved';
	});
}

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
