import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { ACCESS_RULE_ACTIONS, SCOPE_TIERS } from '../../access-types';
import { groupByKey } from '../collections';
import { accessRule, accessRuleTier } from '../db/schema';
import { honouredTiers, ruleTiers, setRuleTiers } from './scope';
import type { AccessRuleAction, ScopeTier } from '../../access-types';
import type { Db } from '../db';

export interface RuleForMatching {
	id: string;
	pattern: string;
	action: AccessRuleAction;
	tiers: ScopeTier[];
	priority: number;
	/** null is an unconditional rule, which is every rule written before D2. */
	requiredLabelId: string | null;
}

/**
 * The shape `patternMatches` understands: an exact domain, or one leading `*.`.
 * Enforced when a rule is entered, so a pattern that could never match anything
 * is rejected at the form rather than discovered at decision time.
 *
 * **It must not be widened to admit a catch-all.** At least two dot-separated
 * labels are required after the optional `*.`, so no rule can match every
 * domain — which is the bound that stops a leaked `facts:write` token from
 * reaching a domain no operator wrote a rule for (inbound API spec §12.2).
 * Pinned by tests/unit/access-rules.test.ts.
 */
export const RULE_PATTERN =
	/^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

/**
 * An exact domain, or one leading `*.` matching any non-empty subdomain prefix.
 * The bare domain does not match its own wildcard: an operator who wants both
 * writes both rules. Inferring it would silently widen `*.acme.example` to
 * include `acme.example`, which is a different decision than the one written.
 */
export function patternMatches(pattern: string, domain: string): boolean {
	const p = pattern.trim().toLowerCase();
	const d = domain.trim().toLowerCase();

	if (!p || !d) return false;
	if (!p.startsWith('*.')) return p === d;

	// ".acme.example" — the leading dot is what stops `evilacme.example` from
	// matching `*.acme.example` as a plain suffix would.
	const suffix = p.slice(1);
	return d.length > suffix.length && d.endsWith(suffix);
}

/**
 * Whether any domain could match both patterns at once.
 *
 * Asked of a fact and a rule, not of two rules: spec §12.1's fourth cost is two
 * parties authoring two patterns that never meet — the operator writes
 * `acme.example`, the CRM asserts `*.acme.example`, and auto-approval silently
 * never fires because a bare domain does not match its own wildcard. The admin
 * facts view uses this to say so before a requester ever hits it.
 */
export function patternsOverlap(a: string, b: string): boolean {
	const left = a.trim().toLowerCase();
	const right = b.trim().toLowerCase();

	const leftWild = left.startsWith('*.');
	const rightWild = right.startsWith('*.');

	if (!leftWild && !rightWild) return left === right;
	if (leftWild && !rightWild) return patternMatches(left, right);
	if (!leftWild && rightWild) return patternMatches(right, left);

	// Two wildcards share every domain deeper than the longer suffix. Compared
	// with the leading dot kept, for the reason `patternMatches` keeps it:
	// without it `*.evilacme.example` would look like a subtree of
	// `*.acme.example`.
	const leftSuffix = left.slice(1);
	const rightSuffix = right.slice(1);

	return leftSuffix.endsWith(rightSuffix) || rightSuffix.endsWith(leftSuffix);
}

/**
 * Lower priority first; a tie goes to the more specific pattern, measured as
 * "an exact match beats a wildcard, then the longer pattern wins". Without a
 * total order the outcome depends on row order, which nobody decided and which
 * would change under an unrelated reindex.
 */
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
	/** The blanket tiers this decision may grant. Empty means explicit documents only. */
	tiers: ScopeTier[];
	ruleId: string | null;
	/**
	 * Rules that matched this domain and were dropped for an unmet label
	 * requirement (spec §6.4). Without it an operator debugging "why didn't the
	 * customer rule fire?" sees an ordinary `review` and no answer at all.
	 */
	labelFiltered: string[];
}

/**
 * How much access an action grants, for comparing a filtered rule against the
 * rule that won without it. Ordering, not the actions themselves, is what
 * "more permissive" needs.
 */
const PERMISSIVENESS: Record<AccessRuleAction, number> = { deny: 0, review: 1, auto_approve: 2 };

/**
 * `assertedLabelIds` is required rather than defaulted: a caller that forgot to
 * pass it would silently get the pre-D2 behaviour, which for a `deny` rule is
 * the widening spec §6.2 exists to prevent.
 */
export function decideFromRules(
	rules: readonly RuleForMatching[],
	domain: string,
	assertedLabelIds: readonly string[]
): RuleDecision {
	const satisfied = (rule: RuleForMatching) =>
		rule.requiredLabelId === null || assertedLabelIds.includes(rule.requiredLabelId);

	const labelFiltered = rules
		.filter((rule) => !satisfied(rule) && patternMatches(rule.pattern, domain))
		.map((rule) => rule.id);

	const matched = matchRule(rules.filter(satisfied), domain);

	// Spec §6.2: a retraction must never make the outcome more permissive, and
	// that risk is not confined to `deny`. A filtered rule shadows the winner
	// when it is strictly stricter — ordered deny < review < auto_approve — and
	// would have beaten the winner outright had its label held. Comparing only
	// the unfiltered winner (an earlier version of this check) missed both: a
	// filtered higher-priority rule can beat a filtered `deny` in an unfiltered
	// contest and hide it, and a filtered `review` is a refusal too, since
	// retracting its label removes a human from the loop exactly as a
	// retracted `deny` would. `matchRule` decides "would have beaten it" so
	// this uses the one tie-break order the rest of the module uses, not a
	// second one invented here.
	const shadowingRefusal = rules.some(
		(rule) =>
			!satisfied(rule) &&
			patternMatches(rule.pattern, domain) &&
			PERMISSIVENESS[rule.action] < PERMISSIVENESS[matched?.action ?? 'review'] &&
			(matched === null || matchRule([rule, matched], domain)?.id === rule.id)
	);

	if (shadowingRefusal) {
		// No rule decided, so no rule is named. `labelFiltered` carries the one
		// that would have, which is what makes this reconstructible.
		return { action: 'review', tiers: [], ruleId: null, labelFiltered };
	}

	// No rule is not an error and not an approval. An unknown domain reaches a
	// human, which is spec §9.3's "everything else becomes pending" — and it
	// carries no blanket, because nothing decided one.
	if (!matched) return { action: 'review', tiers: [], ruleId: null, labelFiltered };

	return {
		action: matched.action,
		// A rule may name `nda` — the table admits it and the backfill preserved
		// it. `honouredTiers` is the one place this phase refuses to grant it,
		// and Phase 3b deletes that filter rather than hunting for clamps.
		tiers: honouredTiers(matched.tiers),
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
}

/**
 * The values a rule form may set; `id` and `createdAt` are the database's.
 * Shared by the create and edit routes because a rule that is valid on one is
 * valid on the other, and the pattern check is the point of the whole schema:
 * a rule that can never match is rejected at entry rather than discovered at
 * decision time, when a stranger is being handed documents.
 */
export const ruleSchema = z.object({
	pattern: z.string().trim().toLowerCase().regex(RULE_PATTERN),
	action: z.enum(ACCESS_RULE_ACTIONS),
	tiers: z.array(z.enum(SCOPE_TIERS)).default([]),
	priority: z.coerce.number().int().min(0).max(10_000),
	// An empty select means "no requirement", which is not the same as an
	// invalid uuid — the form posts '' and this is where it becomes null.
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

/**
 * Listed in the order `matchRule` considers them, so the page reads the way the
 * evaluation runs. The tie-break is more specific than "then by pattern", but
 * showing the priority order is what an operator needs to see.
 */
export async function listRules(db: Db): Promise<AdminRuleRow[]> {
	const rows = await db
		.select()
		.from(accessRule)
		.orderBy(asc(accessRule.priority), asc(accessRule.pattern));

	if (rows.length === 0) return [];

	// One query for every rule's tiers, not one per rule.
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
		tiers
	};
}

export async function createRule(db: Db, input: RuleInput): Promise<string> {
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
		return row.id;
	});
}

export async function updateRule(db: Db, id: string, input: RuleInput): Promise<void> {
	await db.transaction(async (tx) => {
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
	});
}

export async function deleteRule(db: Db, id: string): Promise<void> {
	await db.delete(accessRule).where(eq(accessRule.id, id));
}
