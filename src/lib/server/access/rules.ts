import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { ACCESS_RULE_ACTIONS, SCOPE_TIERS } from '../../access-types';
import { recordEvent, type StaffAct } from '../audit';
import { groupByKey } from '../collections';
import { accessRule, accessRuleTier } from '../db/schema';
import { valueVersion } from '../value-version';
import { coversPublicSuffix } from './public-suffix';
import { honouredTiers, ruleTiers, setRuleTiers } from './scope';
import type { AccessRuleAction, ScopeTier } from '../../access-types';
import type { Db } from '../db';

export interface RuleForMatching {
	id: string;
	pattern: string;
	action: AccessRuleAction;
	tiers: ScopeTier[];
	priority: number;
	requiredLabelId: string | null;
}

/** Must not admit a catch-all: a leaked `facts:write` token could then reach every domain. */
export const RULE_PATTERN =
	/^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

export const MAX_DOMAIN_LENGTH = 253;

/** A bare domain does not match its own wildcard. */
export function patternMatches(pattern: string, domain: string): boolean {
	const p = pattern.trim().toLowerCase();
	const d = domain.trim().toLowerCase();

	if (!p || !d) return false;
	if (!p.startsWith('*.')) return p === d;

	// The leading dot stops `evilacme.example` from matching `*.acme.example`.
	const suffix = p.slice(1);
	return d.length > suffix.length && d.endsWith(suffix);
}

/** The length bound matters: the list's size grows with the square of the domain's length. */
export function candidatePatterns(domain: string): string[] {
	const d = domain.trim().toLowerCase();
	if (!d || d.length > MAX_DOMAIN_LENGTH) return [];

	const candidates = [d];
	for (let dot = d.indexOf('.', 1); dot !== -1; dot = d.indexOf('.', dot + 1)) {
		candidates.push(`*${d.slice(dot)}`);
	}

	return candidates;
}

export function patternsOverlap(a: string, b: string): boolean {
	const left = a.trim().toLowerCase();
	const right = b.trim().toLowerCase();

	const leftWild = left.startsWith('*.');
	const rightWild = right.startsWith('*.');

	if (!leftWild && !rightWild) return left === right;
	if (leftWild && !rightWild) return patternMatches(left, right);
	if (!leftWild && rightWild) return patternMatches(right, left);

	const leftSuffix = left.slice(1);
	const rightSuffix = right.slice(1);

	return leftSuffix.endsWith(rightSuffix) || rightSuffix.endsWith(leftSuffix);
}

/** A total order, so the outcome never depends on row order. */
export function matchRule(
	rules: readonly RuleForMatching[],
	domain: string
): RuleForMatching | null {
	const candidates = rules.filter((rule) => patternMatches(rule.pattern, domain));
	if (candidates.length === 0) return null;

	return candidates.reduce((best, rule) => {
		if (rule.priority !== best.priority) return rule.priority < best.priority ? rule : best;

		const bestWild = best.pattern.startsWith('*.');
		const ruleWild = rule.pattern.startsWith('*.');
		if (bestWild !== ruleWild) return ruleWild ? best : rule;

		return rule.pattern.length > best.pattern.length ? rule : best;
	});
}

export interface RuleDecision {
	action: AccessRuleAction;
	tiers: ScopeTier[];
	ruleId: string | null;
	labelFiltered: string[];
}

const PERMISSIVENESS: Record<AccessRuleAction, number> = { deny: 0, review: 1, auto_approve: 2 };

export function decideFromRules(
	rules: readonly RuleForMatching[],
	domain: string,
	assertedLabelIds: readonly string[]
): RuleDecision {
	const satisfied = (rule: RuleForMatching) =>
		rule.requiredLabelId === null || assertedLabelIds.includes(rule.requiredLabelId);

	const filtered = rules.filter((rule) => !satisfied(rule) && patternMatches(rule.pattern, domain));
	const labelFiltered = filtered.map((rule) => rule.id);

	const matched = matchRule(rules.filter(satisfied), domain);

	// Filtered rules that would have beaten the winner had their label held; no others may constrain it.
	const shadowing = filtered.filter(
		(rule) => matched === null || matchRule([rule, matched], domain)?.id === rule.id
	);

	// Retracting a label must never make the outcome more permissive, so a stricter one means review.
	const shadowingRefusal = shadowing.some(
		(rule) => PERMISSIVENESS[rule.action] < PERMISSIVENESS[matched?.action ?? 'review']
	);

	if (shadowingRefusal) {
		return { action: 'review', tiers: [], ruleId: null, labelFiltered };
	}

	if (!matched) return { action: 'review', tiers: [], ruleId: null, labelFiltered };

	// For the same reason their tiers cap the winner's, even when both rules approve.
	const ceiling = shadowing.reduce<readonly ScopeTier[]>(
		(tiers, rule) => tiers.filter((tier) => rule.tiers.includes(tier)),
		matched.tiers
	);

	return {
		action: matched.action,
		tiers: honouredTiers(ceiling),
		ruleId: matched.id,
		labelFiltered
	};
}

export interface AdminRuleRow {
	id: string;
	pattern: string;
	action: AccessRuleAction;
	tiers: ScopeTier[];
	priority: number;
	requiredLabelId: string | null;
	note: string | null;
	createdAt: Date;
	version: string;
}

export const ruleSchema = z.object({
	pattern: z
		.string()
		.trim()
		.toLowerCase()
		.regex(RULE_PATTERN)
		.refine((value) => !coversPublicSuffix(value), { params: { reason: 'public-suffix' } }),
	action: z.enum(ACCESS_RULE_ACTIONS),
	tiers: z.array(z.enum(SCOPE_TIERS)).default([]),
	priority: z.coerce.number().int().min(0).max(10_000),
	requiredLabelId: z
		.string()
		.trim()
		.transform((value) => value || null)
		.nullable()
		.refine(
			(value) => value === null || z.string().uuid().safeParse(value).success,
			'invalid label'
		),
	note: z
		.string()
		.trim()
		.max(500)
		.transform((value) => value || null)
		.nullable()
});

export type RuleInput = z.output<typeof ruleSchema>;

/** The form still posts boxes ticked before they were hidden; only automatic approval reads tiers. */
export function postedTiers(action: FormDataEntryValue | null, tiers: string[]): string[] {
	return action === 'auto_approve' ? tiers : [];
}

export const ruleFromForm = (form: FormData) => ({
	pattern: form.get('pattern'),
	action: form.get('action'),
	tiers: postedTiers(form.get('action'), form.getAll('tiers').map(String)),
	priority: form.get('priority') ?? 100,
	requiredLabelId: form.get('requiredLabelId') ?? '',
	note: form.get('note') ?? ''
});

export async function listRules(db: Db): Promise<AdminRuleRow[]> {
	const rows = await db
		.select()
		.from(accessRule)
		.orderBy(asc(accessRule.priority), asc(accessRule.pattern));

	if (rows.length === 0) return [];

	const tierRows = await db
		.select({ ruleId: accessRuleTier.ruleId, tier: accessRuleTier.tier })
		.from(accessRuleTier)
		.where(
			inArray(
				accessRuleTier.ruleId,
				rows.map((row) => row.id)
			)
		)
		.orderBy(asc(accessRuleTier.tier));

	const tiers = groupByKey(tierRows, (row) => row.ruleId);

	return rows.map((row) =>
		toAdminRow(
			row,
			(tiers.get(row.id) ?? []).map((tier) => tier.tier as ScopeTier)
		)
	);
}

export async function getRule(db: Db, id: string): Promise<AdminRuleRow | null> {
	const [row] = await db.select().from(accessRule).where(eq(accessRule.id, id)).limit(1);
	return row ? toAdminRow(row, await ruleTiers(db, id)) : null;
}

function toAdminRow(row: typeof accessRule.$inferSelect, tiers: ScopeTier[]): AdminRuleRow {
	return {
		...row,
		action: row.action as AccessRuleAction,
		tiers,
		version: ruleVersion({ ...row, tiers })
	};
}

const ruleVersion = (rule: Omit<RuleInput, 'action'> & { action: string }) =>
	valueVersion([
		rule.pattern,
		rule.action,
		[...new Set(rule.tiers)].sort(),
		rule.priority,
		rule.requiredLabelId,
		rule.note
	]);

/** The row lock comes first: `setRuleTiers` writes only under it. */
async function lockRule(
	db: Db,
	id: string,
	expectedVersion: string
): Promise<AdminRuleRow | 'missing' | 'stale'> {
	await db
		.select({ id: accessRule.id })
		.from(accessRule)
		.where(eq(accessRule.id, id))
		.for('update');
	const rule = await getRule(db, id);
	if (!rule) return 'missing';
	return rule.version === expectedVersion ? rule : 'stale';
}

// Named fields, and the note only by its length: `meta` is published verbatim and can never be
// redacted, and the note is free text.
function ruleAuditMeta(rule: RuleInput): Record<string, unknown> {
	return {
		pattern: rule.pattern,
		action: rule.action,
		tiers: rule.tiers,
		priority: rule.priority,
		requiredLabelId: rule.requiredLabelId,
		noteLength: rule.note?.length ?? 0
	};
}

export async function createRule(db: Db, input: RuleInput, by: StaffAct): Promise<string> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.insert(accessRule)
			.values({
				pattern: input.pattern,
				action: input.action,
				priority: input.priority,
				requiredLabelId: input.requiredLabelId,
				note: input.note
			})
			.returning({ id: accessRule.id });

		if (!row) throw new Error('failed to create rule');

		await setRuleTiers(tx, row.id, input.tiers);
		await recordEvent(tx, {
			action: 'access_rule.created',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'access_rule',
			subjectId: row.id,
			ip: by.ip,
			ua: by.ua,
			meta: ruleAuditMeta(input)
		});
		return row.id;
	});
}

export async function updateRule(
	db: Db,
	id: string,
	expectedVersion: string,
	input: RuleInput,
	by: StaffAct
): Promise<'saved' | 'missing' | 'stale'> {
	return db.transaction(async (tx) => {
		const rule = await lockRule(tx, id, expectedVersion);
		if (typeof rule === 'string') return rule;
		if (ruleVersion(input) === rule.version) return 'saved';

		await tx
			.update(accessRule)
			.set({
				pattern: input.pattern,
				action: input.action,
				priority: input.priority,
				requiredLabelId: input.requiredLabelId,
				note: input.note
			})
			.where(eq(accessRule.id, id));
		await setRuleTiers(tx, id, input.tiers);
		await recordEvent(tx, {
			action: 'access_rule.updated',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'access_rule',
			subjectId: id,
			ip: by.ip,
			ua: by.ua,
			meta: ruleAuditMeta(input)
		});
		return 'saved';
	});
}

export async function deleteRule(
	db: Db,
	id: string,
	expectedVersion: string,
	by: StaffAct
): Promise<'deleted' | 'missing' | 'stale'> {
	return db.transaction(async (tx) => {
		const rule = await lockRule(tx, id, expectedVersion);
		if (typeof rule === 'string') return rule;

		await tx.delete(accessRule).where(eq(accessRule.id, id));
		await recordEvent(tx, {
			action: 'access_rule.deleted',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'access_rule',
			subjectId: id,
			ip: by.ip,
			ua: by.ua,
			meta: ruleAuditMeta(rule)
		});
		return 'deleted';
	});
}
