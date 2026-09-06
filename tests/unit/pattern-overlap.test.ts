import { describe, expect, it } from 'vitest';
import { patternsOverlap } from '../../src/lib/server/access/rules';

describe('patternsOverlap', () => {
	it('is true for identical patterns', () => {
		expect(patternsOverlap('acme.example', 'acme.example')).toBe(true);
		expect(patternsOverlap('*.acme.example', '*.acme.example')).toBe(true);
	});

	// Spec §12.1's fourth cost, and the whole reason this function exists: the
	// operator types the exact form, the CRM asserts the wildcard, and nothing
	// ever matches both.
	it('is false for a bare domain against its own wildcard', () => {
		expect(patternsOverlap('acme.example', '*.acme.example')).toBe(false);
		expect(patternsOverlap('*.acme.example', 'acme.example')).toBe(false);
	});

	it('is true when a wildcard covers an exact pattern', () => {
		expect(patternsOverlap('*.acme.example', 'eu.acme.example')).toBe(true);
		expect(patternsOverlap('eu.acme.example', '*.acme.example')).toBe(true);
	});

	it('is true for nested wildcards, which share every deeper domain', () => {
		expect(patternsOverlap('*.acme.example', '*.eu.acme.example')).toBe(true);
		expect(patternsOverlap('*.eu.acme.example', '*.acme.example')).toBe(true);
	});

	it('is false for a wildcard that only looks like a suffix', () => {
		expect(patternsOverlap('*.acme.example', '*.evilacme.example')).toBe(false);
		expect(patternsOverlap('*.acme.example', '*.acme.test')).toBe(false);
	});
});
