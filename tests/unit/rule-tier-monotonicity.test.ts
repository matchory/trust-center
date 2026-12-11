import { describe, expect, it } from 'vitest';
import { decideFromRules, type RuleForMatching } from '../../src/lib/server/access/rules';
import { SCOPE_TIERS } from '../../src/lib/access-types';
import type { AccessRuleAction, ScopeTier } from '../../src/lib/access-types';

const CUSTOMER = '11111111-1111-1111-1111-111111111111';
const PARTNER = '33333333-3333-3333-3333-333333333333';

function rule(over: Partial<RuleForMatching> & { id: string }): RuleForMatching {
	return {
		pattern: '*.acme.example',
		action: 'auto_approve',
		tiers: [],
		priority: 100,
		requiredLabelId: null,
		...over
	};
}

/**
 * What a decision actually hands over with nobody looking. `deny` and `review`
 * hand over no blanket at all — a `review` reaches a human, which is the
 * outcome §6.2 already treats as "not a widening" when it degrades a filtered
 * refusal. Only an `auto_approve` grants a blanket by pattern, so only its tier
 * set is access.
 */
function blanket(decision: { action: AccessRuleAction; tiers: ScopeTier[] }): ScopeTier[] {
	return decision.action === 'auto_approve' ? decision.tiers : [];
}

describe('spec §6.5 — retracting a label must not widen the tier axis', () => {
	// The configuration §6.5 records verbatim. Before the fix this test failed on
	// the retracted half: p10 left the candidate set, p20 won, and the decision
	// carried `['request']` — a blanket the assertion itself never granted. The
	// widening is what the retraction *caused*, which is the opposite of what an
	// operator retracting a label intends.
	const narrowAboveBroad = [
		rule({ id: 'narrow', priority: 10, tiers: [], requiredLabelId: CUSTOMER }),
		rule({ id: 'broad', priority: 20, tiers: ['request'] })
	];

	it('grants no blanket while the label is asserted', () => {
		const decision = decideFromRules(narrowAboveBroad, 'eu.acme.example', [CUSTOMER]);

		expect(decision.action).toBe('auto_approve');
		expect(decision.ruleId).toBe('narrow');
		expect(decision.tiers).toEqual([]);
	});

	it('grants no more once the label is retracted', () => {
		const decision = decideFromRules(narrowAboveBroad, 'eu.acme.example', []);

		// The fall-through still happens — `broad` is the rule an operator wrote
		// for everyone else and it still decides the action, which is §6.1's
		// point. What it may not do is hand out more than the rule it displaced
		// would have.
		expect(decision.action).toBe('auto_approve');
		expect(decision.ruleId).toBe('broad');
		expect(decision.tiers).toEqual([]);
		expect(decision.labelFiltered).toEqual(['narrow']);
	});

	// The natural direction — a label *earns* more tiers — is untouched. This is
	// the configuration operators actually write, and the ceiling never binds in
	// it, because the filtered rule's set is a superset of the winner's.
	it('leaves the common narrow-earns-more configuration alone', () => {
		const earns = [
			rule({ id: 'customer', priority: 10, tiers: ['request', 'nda'], requiredLabelId: CUSTOMER }),
			rule({ id: 'everyone', priority: 20, tiers: ['request'] })
		];

		expect(decideFromRules(earns, 'eu.acme.example', [CUSTOMER]).tiers).toEqual(['request', 'nda']);

		const retracted = decideFromRules(earns, 'eu.acme.example', []);
		expect(retracted.ruleId).toBe('everyone');
		expect(retracted.tiers).toEqual(['request']);
	});

	// A filtered rule that would have lost anyway decided nothing under the
	// assertion, so it must constrain nothing under the retraction. Otherwise a
	// rule an operator parked *below* the winner would silently clamp it.
	it('ignores a filtered rule that would have lost the contest anyway', () => {
		const rules = [
			rule({ id: 'winner', priority: 10, tiers: ['request'] }),
			rule({ id: 'loser', priority: 20, tiers: [], requiredLabelId: CUSTOMER })
		];

		expect(decideFromRules(rules, 'eu.acme.example', [CUSTOMER]).tiers).toEqual(['request']);
		expect(decideFromRules(rules, 'eu.acme.example', []).tiers).toEqual(['request']);
	});

	// Two filtered rules above the winner: the ceiling is the meet of both, not
	// of whichever happens to come first in the array.
	it('intersects every shadowing rule, order-independently', () => {
		const rules = [
			rule({ id: 'a', priority: 10, tiers: ['request'], requiredLabelId: CUSTOMER }),
			rule({ id: 'b', priority: 11, tiers: ['nda'], requiredLabelId: PARTNER }),
			rule({ id: 'broad', priority: 20, tiers: ['request', 'nda'] })
		];

		expect(decideFromRules(rules, 'eu.acme.example', []).tiers).toEqual([]);
		expect(decideFromRules([...rules].reverse(), 'eu.acme.example', []).tiers).toEqual([]);
	});

	// The ceiling clamps tiers; it does not turn an approval into a review. A
	// filtered rule that is *stricter* on the action axis is §6.2's business and
	// still returns the no-rule-decided shape.
	it('leaves §6.2 to the action axis', () => {
		const rules = [
			rule({ id: 'deny', priority: 10, action: 'deny', tiers: [], requiredLabelId: CUSTOMER }),
			rule({ id: 'broad', priority: 20, tiers: ['request'] })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', []);
		expect(decision.action).toBe('review');
		expect(decision.ruleId).toBeNull();
		expect(decision.tiers).toEqual([]);
	});
});

/**
 * The property, by exhaustion rather than by argument — §6.2's own fix was
 * verified this way, and the count is what made it credible. §6.2's two holes
 * were both cases a two-rule universe cannot express, so the three-rule sweep
 * is not decoration.
 *
 * Before the tier ceiling: **448** retraction-widenings over the two-rule
 * universes and **22,070** over the three-rule ones, every one of them an
 * `auto_approve` falling through to a broader `auto_approve`. After it, zero of
 * both — and the action axis stays at the zero §6.2 established, because
 * `blanket()` counts a `review` as granting nothing.
 */
const LABEL_SETS: string[][] = [[], [CUSTOMER], [PARTNER], [CUSTOMER, PARTNER]];

/**
 * Every retraction-widening in a universe: an asserted label set, a subset of
 * it, and a tier the smaller set grants that the larger one did not.
 */
function widenings(rules: readonly RuleForMatching[], domain: string): string[] {
	const granted = LABEL_SETS.map((labels) => blanket(decideFromRules(rules, domain, labels)));
	const found: string[] = [];

	for (const [i, asserted] of LABEL_SETS.entries()) {
		for (const [j, retracted] of LABEL_SETS.entries()) {
			// Retraction only: every label in the smaller set was in the larger one.
			if (!retracted.every((label) => asserted.includes(label))) continue;

			const extra = granted[j]!.filter((tier) => !granted[i]!.includes(tier));
			if (extra.length > 0) {
				found.push(
					`${domain} ${JSON.stringify(rules)} ${JSON.stringify(asserted)} -> ${JSON.stringify(retracted)} gained ${extra}`
				);
			}
		}
	}

	return found;
}

function variants(id: string, patterns: readonly string[], tierSets: readonly ScopeTier[][]) {
	const out: RuleForMatching[] = [];
	for (const pattern of patterns)
		for (const priority of [10, 20])
			for (const action of ['deny', 'review', 'auto_approve'] as AccessRuleAction[])
				for (const tiers of tierSets)
					for (const requiredLabelId of [null, CUSTOMER, PARTNER])
						out.push({ id, pattern, priority, action, tiers, requiredLabelId });
	return out;
}

describe('spec §6.5 — the monotonicity property, by exhaustion', () => {
	// Both patterns and both domains, so the exact-beats-wildcard tie-break is
	// exercised from both sides.
	it('never grants more under a smaller label set (two rules)', () => {
		const patterns = ['acme.example', '*.acme.example'];
		const tierSets: ScopeTier[][] = [[], ['request'], ['nda'], [...SCOPE_TIERS]];
		const found: string[] = [];

		for (const a of variants('r1', patterns, tierSets)) {
			for (const b of variants('r2', patterns, tierSets)) {
				for (const domain of ['acme.example', 'eu.acme.example']) {
					found.push(...widenings([a, b], domain));
				}
			}
		}

		expect(found.length, found.slice(0, 3).join('\n')).toBe(0);
	});

	// Three rules, one domain and a coarser tier axis to keep the sweep to a
	// second or two. This is the shape that broke §6.2: a filtered rule masking
	// the one that mattered needs a third rule to exist at all.
	//
	// Combinations rather than sequences (`i <= j <= k`), which is a 5.7×
	// reduction for no loss: a rule set is a multiset, `decideFromRules` is
	// order-independent, and that is pinned separately above and in
	// `access-rules.test.ts`.
	//
	// Its own budget, not the suite's: this is pure computation, so its duration
	// measures how busy the machine is. It took 3.2 to 5.4s with other suites
	// running beside it, which straddles the 5s default. One test's allowance
	// rather than a longer default, so a hang anywhere else is still caught at 5s.
	it('never grants more under a smaller label set (three rules)', { timeout: 20_000 }, () => {
		const patterns = ['*.acme.example', 'eu.acme.example', 'other.example'];
		const tierSets: ScopeTier[][] = [[], ['request'], [...SCOPE_TIERS]];
		const universe = variants('r', patterns, tierSets);
		const found: string[] = [];

		for (let i = 0; i < universe.length; i++) {
			for (let j = i; j < universe.length; j++) {
				for (let k = j; k < universe.length; k++) {
					const rules = [
						{ ...universe[i]!, id: 'r1' },
						{ ...universe[j]!, id: 'r2' },
						{ ...universe[k]!, id: 'r3' }
					];
					found.push(...widenings(rules, 'eu.acme.example'));
				}
			}
		}

		expect(found.length, found.slice(0, 3).join('\n')).toBe(0);
	});
});
