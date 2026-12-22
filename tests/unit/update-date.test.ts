// Before any date below: Node reads `TZ` again when it is set.
process.env.TZ = 'America/Los_Angeles';

import { describe, expect, it } from 'vitest';
import { fromUtcInput, updateState, utcInputValue } from '../../src/lib/admin/updates';

describe('the update editor date', () => {
	it('runs in a zone that is not UTC', () => {
		// In UTC every case below would pass on the bug it guards against.
		expect(new Date('2026-07-01T12:00:00Z').getTimezoneOffset()).not.toBe(0);
		expect(new Date('2026-07-01T12:00').toISOString()).not.toBe('2026-07-01T12:00:00.000Z');
	});

	it('reads back exactly what it showed: a save that touches nothing moves nothing', () => {
		const stored = new Date('2026-07-01T12:34:00.000Z');
		expect(utcInputValue(stored)).toBe('2026-07-01T12:34');
		expect(fromUtcInput(utcInputValue(stored))).toBe(stored.toISOString());
	});

	it('reads a typed date as UTC, with or without seconds', () => {
		expect(fromUtcInput('2026-01-15T08:00')).toBe('2026-01-15T08:00:00.000Z');
		expect(fromUtcInput('2026-01-15T08:00:30')).toBe('2026-01-15T08:00:30.000Z');
	});

	it('is a draft when empty, and hands anything else on for the operation to refuse', () => {
		expect(fromUtcInput('')).toBeNull();
		expect(fromUtcInput('  ')).toBeNull();
		expect(fromUtcInput('tomorrow')).toBe('tomorrow');
		// `Date.UTC` would roll it over to 2 March.
		expect(fromUtcInput('2026-02-30T10:00')).toBe('2026-02-30T10:00');
	});

	it('shows no date for a draft', () => {
		expect(utcInputValue(null)).toBe('');
	});
});

describe('updateState', () => {
	const now = new Date('2026-07-01T12:00:00Z');

	it('reads the date as whether and when', () => {
		expect(updateState(null, now, ['de'])).toBe('draft');
		expect(updateState(new Date('2026-07-02T00:00:00Z'), now, ['de'])).toBe('scheduled');
		expect(updateState(new Date('2026-06-30T00:00:00Z'), now, ['de'])).toBe('published');
		expect(updateState(new Date('2026-06-30T00:00:00Z'), now, [])).toBe('hidden');
	});
});
