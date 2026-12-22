import { describe, expect, it } from 'vitest';
import {
	candidatePatterns,
	decideFromRules,
	matchRule,
	patternMatches,
	RULE_PATTERN
} from '../../src/lib/server/access/rules';
import { labelIdsForDomain } from '../../src/lib/server/access/labels';
import type { RuleForMatching } from '../../src/lib/server/access/rules';
import type { Db } from '../../src/lib/server/db';

function rule(partial: Partial<RuleForMatching> & { pattern: string }): RuleForMatching {
	return {
		id: partial.pattern,
		pattern: partial.pattern,
		action: partial.action ?? 'review',
		tiers: partial.tiers ?? ['request'],
		priority: partial.priority ?? 100,
		requiredLabelId: partial.requiredLabelId ?? null
	};
}

describe('patternMatches', () => {
	it('matches an exact domain', () => {
		expect(patternMatches('acme.example', 'acme.example')).toBe(true);
		expect(patternMatches('acme.example', 'notacme.example')).toBe(false);
	});

	it('matches a leading wildcard against subdomains only', () => {
		expect(patternMatches('*.acme.example', 'eu.acme.example')).toBe(true);
		expect(patternMatches('*.acme.example', 'a.b.acme.example')).toBe(true);
		expect(patternMatches('*.acme.example', 'acme.example')).toBe(false);
	});

	it('is case-insensitive', () => {
		expect(patternMatches('ACME.example', 'acme.EXAMPLE')).toBe(true);
	});

	it('does not treat the wildcard as a substring match', () => {
		expect(patternMatches('*.acme.example', 'evilacme.example')).toBe(false);
	});

	it('refuses empty input on either side', () => {
		expect(patternMatches('', 'acme.example')).toBe(false);
		expect(patternMatches('acme.example', '')).toBe(false);
	});
});

describe('candidatePatterns', () => {
	it('lists the domain and a wildcard above each of its dots, never its own', () => {
		expect(candidatePatterns(' EU.Acme.example ')).toEqual([
			'eu.acme.example',
			'*.acme.example',
			'*.example'
		]);
		expect(candidatePatterns('acme.example')).not.toContain('*.acme.example');
		expect(candidatePatterns('')).toEqual([]);
	});

	it('climbs every level of a deep domain', () => {
		expect(candidatePatterns('a.b.c.acme.example')).toEqual([
			'a.b.c.acme.example',
			'*.b.c.acme.example',
			'*.c.acme.example',
			'*.acme.example',
			'*.example'
		]);
	});

	it('offers nothing for a domain longer than a DNS name', () => {
		const longest = `${'a.'.repeat(123)}example`;
		expect(longest).toHaveLength(253);
		expect(candidatePatterns(longest)).toHaveLength(124);

		expect(candidatePatterns(`a.${longest}`)).toEqual([]);
	});

	// The SQL may only narrow, so every pattern `patternMatches` accepts has to be a candidate.
	it('contains every pattern patternMatches accepts', () => {
		const domains = [
			'acme.example',
			'eu.acme.example',
			'a.b.acme.example',
			'evilacme.example',
			'ACME.Example',
			'.acme.example',
			'example',
			'x.y'
		];
		const patterns = [
			...domains.map((domain) => domain.toLowerCase()),
			...domains.map((domain) => `*.${domain.toLowerCase()}`),
			'*.example',
			'*.y',
			'*.cme.example'
		];

		for (const domain of domains) {
			const candidates = candidatePatterns(domain);
			for (const pattern of patterns) {
				if (patternMatches(pattern, domain))
					expect(candidates, `${pattern} ~ ${domain}`).toContain(pattern);
			}
			for (const candidate of candidates) {
				expect(patternMatches(candidate, domain), `${candidate} ~ ${domain}`).toBe(true);
			}
		}
	});
});

describe('labelIdsForDomain', () => {
	const unreachable = {
		select: () => {
			throw new Error('queried');
		}
	} as unknown as Db;

	it('asks the database nothing about a domain longer than a DNS name', async () => {
		await expect(labelIdsForDomain(unreachable, 'acme.example')).rejects.toThrow('queried');

		const overlong = `${'a.'.repeat(124)}example`;
		await expect(labelIdsForDomain(unreachable, overlong)).resolves.toEqual([]);
	});
});

describe('matchRule', () => {
	it('returns null when nothing matches', () => {
		expect(matchRule([rule({ pattern: 'acme.example' })], 'other.example')).toBeNull();
	});

	it('prefers the lower priority number', () => {
		const matched = matchRule(
			[
				rule({ pattern: 'acme.example', priority: 50, action: 'deny' }),
				rule({ pattern: 'acme.example', priority: 10, action: 'auto_approve' })
			],
			'acme.example'
		);

		expect(matched?.action).toBe('auto_approve');
	});

	it('breaks a priority tie in favour of the more specific pattern', () => {
		const matched = matchRule(
			[
				rule({ pattern: '*.acme.example', priority: 100, action: 'review' }),
				rule({ pattern: 'eu.acme.example', priority: 100, action: 'auto_approve' })
			],
			'eu.acme.example'
		);

		expect(matched?.action).toBe('auto_approve');
	});

	it('is order-independent', () => {
		const rules = [
			rule({ pattern: '*.acme.example', priority: 100, action: 'review' }),
			rule({ pattern: 'eu.acme.example', priority: 100, action: 'auto_approve' })
		];

		expect(matchRule(rules, 'eu.acme.example')?.action).toBe(
			matchRule([...rules].reverse(), 'eu.acme.example')?.action
		);
	});

	it('prefers the longer wildcard when both are wildcards at equal priority', () => {
		const matched = matchRule(
			[
				rule({ pattern: '*.example', priority: 100, action: 'deny' }),
				rule({ pattern: '*.acme.example', priority: 100, action: 'auto_approve' })
			],
			'eu.acme.example'
		);

		expect(matched?.action).toBe('auto_approve');
	});
});

describe('decideFromRules', () => {
	it('defaults to review when no rule matches', () => {
		const decision = decideFromRules([], 'stranger.example', []);

		expect(decision.action).toBe('review');
		expect(decision.tiers).toEqual([]);
		expect(decision.ruleId).toBeNull();
	});

	it('carries the matched rule id so the decision is reconstructible', () => {
		const decision = decideFromRules(
			[rule({ pattern: 'acme.example', action: 'auto_approve', tiers: ['request'] })],
			'acme.example',
			[]
		);

		expect(decision).toEqual({
			action: 'auto_approve',
			tiers: ['request'],
			ruleId: 'acme.example',
			labelFiltered: []
		});
	});

	it('keeps both tiers now that the phase honours them', () => {
		// `scopeNeedsAHuman`, not this function, sends a blanket carrying an agreement to a person.
		const decision = decideFromRules(
			[rule({ pattern: 'acme.example', action: 'auto_approve', tiers: ['request', 'nda'] })],
			'acme.example',
			[]
		);

		expect(decision.tiers).toEqual(['request', 'nda']);
	});

	it('keeps a blanket a rule names as nda alone', () => {
		const decision = decideFromRules(
			[rule({ pattern: 'acme.example', action: 'auto_approve', tiers: ['nda'] })],
			'acme.example',
			[]
		);

		expect(decision.tiers).toEqual(['nda']);
	});
});

describe('RULE_PATTERN', () => {
	it('accepts the two forms the matcher understands', () => {
		expect(RULE_PATTERN.test('acme.example')).toBe(true);
		expect(RULE_PATTERN.test('*.acme.example')).toBe(true);
		expect(RULE_PATTERN.test('eu.acme.co.uk')).toBe(true);
	});

	it('rejects patterns that could never match anything', () => {
		for (const pattern of ['*', '*.example', 'acme', '*acme.example', '', '.acme.example']) {
			expect(RULE_PATTERN.test(pattern), pattern).toBe(false);
		}
	});
});

describe('RULE_PATTERN containment (spec §12.2)', () => {
	// A catch-all would let a leaked `facts:write` token reach any domain by asserting a label.
	it('rejects every catch-all shape', () => {
		for (const pattern of ['*', '*.', '*.example', 'example', '.example', '*.*', '**.example']) {
			expect(RULE_PATTERN.test(pattern)).toBe(false);
		}
	});

	it('requires at least two dot-separated labels after an optional wildcard', () => {
		expect(RULE_PATTERN.test('acme.example')).toBe(true);
		expect(RULE_PATTERN.test('*.acme.example')).toBe(true);
		expect(RULE_PATTERN.test('acme')).toBe(false);
		expect(RULE_PATTERN.test('*.acme')).toBe(false);
	});
});
