import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { ACCESS_RULE_ACTIONS, SCOPE_TIERS } from '../../access-types';
import { recordEvent, type StaffAct } from '../audit';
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

/** The longest name DNS admits, and so the longest pattern a fact may carry. */
export const MAX_DOMAIN_LENGTH = 253;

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
 * Every pattern `patternMatches` could accept for `domain`: the domain itself,
 * and `*.` before each suffix that follows one of its dots. It is the inverse
 * of `patternMatches`, so it narrows a lookup to an indexed `IN` and leaves
 * the deciding to `patternMatches`: a stored pattern outside this set matches
 * nothing.
 *
 * The dot at position 0 is skipped on purpose: `*.acme.example` is never a
 * candidate for `acme.example`, for the reason `patternMatches` gives.
 *
 * Exact for stored patterns in normal form (trimmed, lowercase), which the only
 * writer of `domain_label` guarantees — `/api/v2/facts` lowercases and trims
 * before `RULE_PATTERN` sees the value.
 *
 * A domain longer than a DNS name has no candidates. The list is one entry per
 * label, each a suffix of the domain, so it grows with the square of an address
 * whose length no caller is obliged to cap; and `/api/v2/facts` stores no
 * pattern longer than `MAX_DOMAIN_LENGTH`, so nothing such a domain could match
 * is there to be found.
 */
export function candidatePatterns(domain: string): string[] {
	const d = domain.trim().toLowerCase();
	if (!d || d.length > MAX_DOMAIN_LENGTH) return [];

	const candidates = [d];
	for (let dot = d.indexOf('.', 1); dot !== -1; dot = d.indexOf('.', dot + 1)) {
		candidates.push(`*${d.slice(dot)}`);
	}

	return candidates;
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
	/**
	 * The blanket tiers this decision may grant. Empty means explicit documents
	 * only. Not necessarily the winning rule's own set: a label-filtered rule
	 * that would have beaten it caps this at what that rule would have granted
	 * (spec §6.5), so `ruleId` alone does not reconstruct it — `labelFiltered`
	 * is the other half.
	 */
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

	const filtered = rules.filter((rule) => !satisfied(rule) && patternMatches(rule.pattern, domain));
	const labelFiltered = filtered.map((rule) => rule.id);

	const matched = matchRule(rules.filter(satisfied), domain);

	// The filtered rules that actually decided something under the assertion:
	// they matched this domain and would have beaten the winner outright had
	// their label held. Everything a retraction can widen is measured against
	// exactly this set — a filtered rule that would have *lost* anyway granted
	// nothing before the retraction either, so it may constrain nothing after.
	//
	// `matchRule` decides "would have beaten it", so this uses the one tie-break
	// order the rest of the module uses rather than a second one invented here.
	// A pairwise head-to-head is sufficient because that comparator is
	// lexicographic on (priority, exact-beats-wildcard, longer pattern) and its
	// fold is therefore a pairwise maximum: re-admitting one filtered rule
	// yields `max(winner, rule)`. Comparing against the *unfiltered* winner (an
	// earlier version of this check) was wrong — another filtered rule can win
	// that contest and hide the one that matters.
	const shadowing = filtered.filter(
		(rule) => matched === null || matchRule([rule, matched], domain)?.id === rule.id
	);

	// Spec §6.2, the action axis: a retraction must never make the outcome more
	// permissive, and that risk is not confined to `deny`. A shadowing rule
	// strictly stricter than the winner — ordered deny < review < auto_approve —
	// sends the decision to a human instead. A filtered `review` is a refusal
	// too: retracting its label removes a human from the loop exactly as a
	// retracted `deny` would.
	const shadowingRefusal = shadowing.some(
		(rule) => PERMISSIVENESS[rule.action] < PERMISSIVENESS[matched?.action ?? 'review']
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

	// Spec §6.5, the tier axis: a shadowing rule's tier set is a *ceiling* on the
	// winner's. Ordering the three actions closes the action axis and leaves this
	// open, because both rules can be `auto_approve` — a narrow label-gated rule
	// with tiers `[]` above a broad unconditional one with `['request']` granted
	// nothing while the label held and a blanket once it was retracted, which is
	// the opposite of what retracting a label means.
	//
	// The intersection, not a degradation to `review`: no refusal was silenced
	// here, a *narrowing* was, so the proportionate answer is to reapply the
	// narrowing rather than to escalate. §6.1's fall-through survives intact —
	// the lower-priority rule an operator deliberately wrote still decides the
	// action, and still decides the tiers wherever it grants no more than the
	// rule it displaced would have. The common configuration (a label *earns*
	// extra tiers) is a superset and never binds.
	//
	// The backlog's objection was that tier sets are only a partial order and
	// degrading on one is a design decision. It is a design decision, and this
	// is it — but no order is needed: the subset lattice has a meet, so the
	// ceiling is total and there is no comparison to invent. What it costs is
	// stated in §6.5: a stateless decision cannot tell "retracted" from "never
	// asserted" (§5.2 keeps no assertion history), so the ceiling binds in both
	// cases. An operator who wants the broad rule's full set for an unlabelled
	// domain writes the narrow rule *below* it, where it never wins and never
	// shadows.
	const ceiling = shadowing.reduce<readonly ScopeTier[]>(
		(tiers, rule) => tiers.filter((tier) => rule.tiers.includes(tier)),
		matched.tiers
	);

	return {
		action: matched.action,
		// A rule may name `nda` — the table admits it and the backfill preserved
		// it. `honouredTiers` is the one place this phase refuses to grant it,
		// and Phase 3b deletes that filter rather than hunting for clamps.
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

/**
 * What an `access_rule.*` audit event publishes about a rule.
 *
 * The whole rule, because a rule decides who gets documents without a human
 * in the loop and the audit row is the only place a deleted one survives —
 * **except the note body**. `ruleSchema.note` is 500 characters of operator
 * free text, and `meta` is published verbatim to every `activity:read`
 * consumer, in a column that can never be corrected, deleted or redacted and
 * that the requester-erasure path does not touch. It is not requester personal
 * data by the audit log's invariant, but it is the one `meta` field an operator
 * can type a customer name or a deal detail into, and in practice they do.
 *
 * `noteLength` keeps the audit fact — a note of this size was set, `0` for none
 * — without the text. The note itself is unaffected: it is still stored on
 * `access_rule`, still shown on the rules page, and still editable and
 * deletable, which is precisely what the audit column is not.
 *
 * Not a spread of the input: a field added to `ruleSchema` must not reach a
 * published column by default.
 */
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

/**
 * No duplicate guard, deliberately: `access_rule.pattern` carries no unique
 * constraint, and two rules for one domain is a legitimate configuration —
 * `matchRule` breaks the tie by priority.
 */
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

/** Answers whether the rule exists; a stale form's save records nothing. */
export async function updateRule(
	db: Db,
	id: string,
	input: RuleInput,
	by: StaffAct
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const changed = await tx
			.update(accessRule)
			.set({
				pattern: input.pattern,
				action: input.action,
				priority: input.priority,
				requiredLabelId: input.requiredLabelId,
				note: input.note
			})
			.where(eq(accessRule.id, id))
			.returning({ id: accessRule.id });
		// No rule, so no tiers to hang on it: the tier rows reference the rule.
		if (changed.length === 0) return false;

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
		return true;
	});
}

/**
 * Read before the delete, in its transaction: the audit row is the only place a
 * deleted rule survives, and "what did that rule say" is the question asked
 * afterwards. Answers whether the rule existed; a second delete records nothing.
 */
export async function deleteRule(db: Db, id: string, by: StaffAct): Promise<boolean> {
	return db.transaction(async (tx) => {
		const rule = await getRule(tx, id);
		if (!rule) return false;

		// Decided by the delete, not the read: of two concurrent deletes both
		// read the rule, and only the one whose DELETE removed it records.
		const deleted = await tx
			.delete(accessRule)
			.where(eq(accessRule.id, id))
			.returning({ id: accessRule.id });
		if (deleted.length === 0) return false;

		await recordEvent(tx, {
			action: 'access_rule.deleted',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'access_rule',
			subjectId: id,
			ip: by.ip,
			ua: by.ua,
			meta: ruleAuditMeta(rule)
		});
		return true;
	});
}
