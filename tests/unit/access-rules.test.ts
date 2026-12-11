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
		// The bare domain is NOT a subdomain of itself. An operator wanting both
		// writes both rules, which is visible; inferring it is not.
		expect(patternMatches('*.acme.example', 'acme.example')).toBe(false);
	});

	it('is case-insensitive', () => {
		expect(patternMatches('ACME.example', 'acme.EXAMPLE')).toBe(true);
	});

	it('does not treat the wildcard as a substring match', () => {
		// The failure that would quietly hand documents to a lookalike domain.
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

	// Three levels would pass a matcher that stopped climbing after two
	// wildcards; a fact asserted high in a deep tree is the case that loses.
	it('climbs every level of a deep domain', () => {
		expect(candidatePatterns('a.b.c.acme.example')).toEqual([
			'a.b.c.acme.example',
			'*.b.c.acme.example',
			'*.c.acme.example',
			'*.acme.example',
			'*.example'
		]);
	});

	// The list is one bound parameter per label, each a suffix of the domain,
	// so its size is quadratic in an address nobody capped. 253 is the longest
	// name DNS admits and the longest pattern `/api/v1/facts` stores.
	it('offers nothing for a domain longer than a DNS name', () => {
		const longest = `${'a.'.repeat(123)}example`;
		expect(longest).toHaveLength(253);
		expect(candidatePatterns(longest)).toHaveLength(124);

		expect(candidatePatterns(`a.${longest}`)).toEqual([]);
	});

	// The property `labelIdsForDomain` rests on: the SQL may only narrow, so
	// every pattern `patternMatches` accepts must be a candidate. Checked over
	// every pairing of a set that includes the cases the matcher distinguishes
	// — bare against wildcard, lookalike suffixes, case, and a leading dot.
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
	// A database that fails on any use: the refusal has to come before the
	// query, or an over-long address still costs a statement with hundreds of
	// parameters.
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
		// Otherwise the outcome depends on row order, which is not a decision
		// anybody made and would change under an unrelated reindex.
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
		// The safe default: an unknown domain reaches a human, never a document.
		// Phase 2 returned a `request` ceiling here; a set makes "review,
		// granting nothing by pattern" expressible, which is what an unknown
		// domain deserves.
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
		// `nda` used to be dropped here, because nothing could record an
		// acceptance. It is kept now — what stops a pattern match handing out
		// gated documents is `blanketNeedsAHuman` in verify.ts, which sends a
		// blanket carrying an agreement to a person instead of dropping the tier
		// and quietly granting the rest.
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
		// Rejected at entry rather than discovered at decision time.
		for (const pattern of ['*', '*.example', 'acme', '*acme.example', '', '.acme.example']) {
			expect(RULE_PATTERN.test(pattern), pattern).toBe(false);
		}
	});
});

describe('RULE_PATTERN containment (spec §12.2)', () => {
	// Not a style rule. A catch-all pattern would let one rule fire for every
	// domain, and a leaked `facts:write` token could then reach any domain by
	// asserting a label — the containment the inbound API's §12.2 leans on is
	// exactly "an operator must have written a rule for this domain first".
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
