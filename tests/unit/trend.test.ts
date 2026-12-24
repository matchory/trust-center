import { describe, expect, it } from 'vitest';
import { relativeTrend, shareTrend } from '../../src/lib/admin/trend';
import { formatShare } from '../../src/lib/format';

describe('relativeTrend', () => {
	it('gives the change in whole percent of the value before', () => {
		expect(relativeTrend(41, 21, 'up', 'en')).toMatchObject({
			direction: 'up',
			tone: 'good',
			text: expect.stringContaining('95')
		});
		expect(relativeTrend(10, 20, 'up', 'en')).toMatchObject({ direction: 'down', tone: 'bad' });
	});

	it('reads a longer wait as bad news and a shorter one as good', () => {
		expect(relativeTrend(19, 15, 'down', 'en')).toMatchObject({ direction: 'up', tone: 'bad' });
		expect(relativeTrend(15, 19, 'down', 'en')).toMatchObject({ direction: 'down', tone: 'good' });
	});

	it('is flat where the change rounds to nothing', () => {
		expect(relativeTrend(1003, 1000, 'up', 'en')).toMatchObject({ direction: 'flat' });
		expect(relativeTrend(0, 0, 'up', 'en')).toMatchObject({ direction: 'flat', tone: 'neutral' });
	});

	it('names no percentage of zero', () => {
		const trend = relativeTrend(5, 0, 'up', 'en');
		expect(trend).toMatchObject({ direction: 'up' });
		expect(trend!.text).not.toMatch(/\d|∞|NaN/);
	});

	it('is absent where either value is', () => {
		expect(relativeTrend(null, 5, 'up', 'en')).toBeNull();
		expect(relativeTrend(5, null, 'up', 'en')).toBeNull();
	});
});

describe('shareTrend', () => {
	it('is the difference of the two percentages as shown', () => {
		expect(shareTrend(24 / 34, 0.86, null)).toMatchObject({
			direction: 'down',
			tone: 'neutral',
			text: expect.stringContaining('15')
		});
		expect(shareTrend(null, 0.5, null)).toBeNull();
	});

	it('rounds each share as the page does', () => {
		expect(formatShare(23 / 40, 'en')).toBe(formatShare(0.58, 'en'));
		expect(shareTrend(23 / 40, 0.58, null)).toMatchObject({ direction: 'flat' });
	});
});
