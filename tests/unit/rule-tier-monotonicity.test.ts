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

/** Only an `auto_approve` grants a blanket with nobody looking. */
function blanket(decision: { action: AccessRuleAction; tiers: ScopeTier[] }): ScopeTier[] {
	return decision.action === 'auto_approve' ? decision.tiers : [];
}

describe('spec §6.5 — retracting a label must not widen the tier axis', () => {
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

		expect(decision.action).toBe('auto_approve');
		expect(decision.ruleId).toBe('broad');
		expect(decision.tiers).toEqual([]);
		expect(decision.labelFiltered).toEqual(['narrow']);
	});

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

	it('ignores a filtered rule that would have lost the contest anyway', () => {
		const rules = [
			rule({ id: 'winner', priority: 10, tiers: ['request'] }),
			rule({ id: 'loser', priority: 20, tiers: [], requiredLabelId: CUSTOMER })
		];

		expect(decideFromRules(rules, 'eu.acme.example', [CUSTOMER]).tiers).toEqual(['request']);
		expect(decideFromRules(rules, 'eu.acme.example', []).tiers).toEqual(['request']);
	});

	it('intersects every shadowing rule, order-independently', () => {
		const rules = [
			rule({ id: 'a', priority: 10, tiers: ['request'], requiredLabelId: CUSTOMER }),
			rule({ id: 'b', priority: 11, tiers: ['nda'], requiredLabelId: PARTNER }),
			rule({ id: 'broad', priority: 20, tiers: ['request', 'nda'] })
		];

		expect(decideFromRules(rules, 'eu.acme.example', []).tiers).toEqual([]);
		expect(decideFromRules([...rules].reverse(), 'eu.acme.example', []).tiers).toEqual([]);
	});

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
 * Checked by exhaustion over whole rule universes: two rules cannot express every hole, so three
 * are swept too.
 */
const LABEL_SETS: string[][] = [[], [CUSTOMER], [PARTNER], [CUSTOMER, PARTNER]];

function widenings(rules: readonly RuleForMatching[], domain: string): string[] {
	const granted = LABEL_SETS.map((labels) => blanket(decideFromRules(rules, domain, labels)));
	const found: string[] = [];

	for (const [i, asserted] of LABEL_SETS.entries()) {
		for (const [j, retracted] of LABEL_SETS.entries()) {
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

	// Combinations, not sequences: `decideFromRules` is order-independent. The budget is its own
	// because this is pure computation, and a busy machine takes it past the 5 s default.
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
