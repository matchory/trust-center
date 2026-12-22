import { describe, expect, it } from 'vitest';
import { decideFromRules, type RuleForMatching } from '../../src/lib/server/access/rules';

const CUSTOMER = '11111111-1111-1111-1111-111111111111';
const SANCTIONED = '22222222-2222-2222-2222-222222222222';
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

describe('decideFromRules with label requirements', () => {
	it('applies a rule whose label is asserted', () => {
		const rules = [rule({ id: 'r1', requiredLabelId: CUSTOMER })];

		const decision = decideFromRules(rules, 'eu.acme.example', [CUSTOMER]);

		expect(decision.action).toBe('auto_approve');
		expect(decision.ruleId).toBe('r1');
		expect(decision.labelFiltered).toEqual([]);
	});

	it('falls through to a lower-priority rule when the label is missing', () => {
		const rules = [
			rule({ id: 'r1', priority: 10, requiredLabelId: CUSTOMER }),
			rule({ id: 'r2', priority: 20, action: 'review' })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision.action).toBe('review');
		expect(decision.ruleId).toBe('r2');
		expect(decision.labelFiltered).toEqual(['r1']);
	});

	it('reaches no rule at all when the only candidate is filtered', () => {
		const rules = [rule({ id: 'r1', requiredLabelId: CUSTOMER })];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision).toEqual({
			action: 'review',
			tiers: [],
			ruleId: null,
			labelFiltered: ['r1']
		});
	});

	// Retracting a label must not lift a refusal: a CRM that syncs an empty set would widen access.
	it('degrades a filtered-out deny to review rather than falling through', () => {
		const rules = [
			rule({ id: 'deny', priority: 10, action: 'deny', requiredLabelId: SANCTIONED }),
			rule({ id: 'ok', priority: 20, action: 'auto_approve' })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision.action).toBe('review');
		expect(decision.ruleId).toBeNull();
		expect(decision.labelFiltered).toEqual(['deny']);
	});

	it('still denies when a satisfied deny stands behind the filtered one', () => {
		const rules = [
			rule({ id: 'deny-labelled', priority: 10, action: 'deny', requiredLabelId: SANCTIONED }),
			rule({ id: 'deny-plain', priority: 20, action: 'deny' })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision.action).toBe('deny');
		expect(decision.ruleId).toBe('deny-plain');
	});

	it('names only rules that could have applied to this domain', () => {
		const rules = [
			rule({ id: 'here', requiredLabelId: CUSTOMER }),
			rule({ id: 'elsewhere', pattern: '*.other.example', requiredLabelId: CUSTOMER })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision.labelFiltered).toEqual(['here']);
	});

	// A higher-priority filtered rule must not hide the filtered deny behind it.
	it('degrades to review when a filtered deny is masked by another filtered rule', () => {
		const rules = [
			rule({ id: 'gate', priority: 10, action: 'review', requiredLabelId: PARTNER }),
			rule({ id: 'deny', priority: 20, action: 'deny', requiredLabelId: SANCTIONED }),
			rule({ id: 'ok', priority: 30, action: 'auto_approve' })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', [SANCTIONED]);
		expect(decision.action).toBe('deny');

		const retracted = decideFromRules(rules, 'eu.acme.example', []);
		expect(retracted.action).toBe('review');
		expect(retracted.ruleId).toBeNull();
	});

	it('does not fall through a filtered review to a lower-priority auto_approve', () => {
		const rules = [
			rule({ id: 'gate', priority: 10, action: 'review', requiredLabelId: PARTNER }),
			rule({ id: 'ok', priority: 20, action: 'auto_approve' })
		];

		const decision = decideFromRules(rules, 'eu.acme.example', []);

		expect(decision.action).toBe('review');
		expect(decision.ruleId).toBeNull();
		expect(decision.labelFiltered).toEqual(['gate']);
	});

	it('is unchanged for a rule set that uses no labels', () => {
		const rules = [rule({ id: 'r1', action: 'auto_approve' })];

		expect(decideFromRules(rules, 'eu.acme.example', [])).toEqual({
			action: 'auto_approve',
			tiers: [],
			ruleId: 'r1',
			labelFiltered: []
		});
	});
});
