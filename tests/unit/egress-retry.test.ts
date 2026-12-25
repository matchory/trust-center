import { describe, expect, it } from 'vitest';
import {
	MAX_ATTEMPTS,
	parseRetryAfter,
	retryDelaySeconds
} from '../../src/lib/server/egress/client';

describe('retryDelaySeconds', () => {
	it('spreads ten attempts over about three days', () => {
		const delays = Array.from({ length: MAX_ATTEMPTS - 1 }, (_, index) =>
			retryDelaySeconds(index + 1, null, 0)
		);
		const days = delays.reduce((total, delay) => total + delay, 0) / 86_400;

		expect(MAX_ATTEMPTS).toBe(10);
		expect(delays[0]).toBe(5);
		expect(days).toBeGreaterThan(3);
		expect(days).toBeLessThan(3.5);
	});

	it('adds jitter, never takes any away', () => {
		expect(retryDelaySeconds(2, null, 1)).toBeCloseTo(330);
	});

	it('waits as long as the receiver asks, and never less than the schedule', () => {
		expect(retryDelaySeconds(1, 600, 0)).toBe(600);
		expect(retryDelaySeconds(3, 0, 0)).toBe(1800);
	});
});

describe('parseRetryAfter', () => {
	const NOW = Date.parse('2026-01-01T00:00:00Z');

	it('reads seconds and a date, capped at a day', () => {
		expect(parseRetryAfter('30', NOW)).toBe(30);
		expect(parseRetryAfter('Thu, 01 Jan 2026 00:10:00 GMT', NOW)).toBe(600);
		expect(parseRetryAfter('9999999', NOW)).toBe(86_400);
	});

	it('ignores what it cannot read, and the past', () => {
		for (const value of [undefined, '', 'soon', 'Wed, 31 Dec 2025 00:00:00 GMT']) {
			expect(parseRetryAfter(value, NOW)).toBeNull();
		}
	});
});
