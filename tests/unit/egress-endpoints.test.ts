import { describe, expect, it } from 'vitest';
import {
	highFrequencyPatterns,
	HIGH_FREQUENCY_WEEKLY_EVENTS
} from '../../src/lib/server/egress/endpoints';

describe('highFrequencyPatterns', () => {
	it('warns only above the threshold, and reports the count it warned on', () => {
		const rates = { 'document.downloaded': HIGH_FREQUENCY_WEEKLY_EVENTS + 1 };

		expect(highFrequencyPatterns(['document.downloaded'], rates)).toEqual([
			{ pattern: 'document.downloaded', weekly: HIGH_FREQUENCY_WEEKLY_EVENTS + 1 }
		]);
	});

	it('does not warn at exactly the threshold', () => {
		const rates = { 'document.downloaded': HIGH_FREQUENCY_WEEKLY_EVENTS };

		expect(highFrequencyPatterns(['document.downloaded'], rates)).toEqual([]);
	});

	it('sums every action a wildcard matches rather than taking the largest', () => {
		const half = Math.ceil(HIGH_FREQUENCY_WEEKLY_EVENTS * 0.6);
		const rates = { 'document.downloaded': half, 'document.viewed': half };

		expect(highFrequencyPatterns(['document.*'], rates)).toEqual([
			{ pattern: 'document.*', weekly: half * 2 }
		]);
	});

	it('ignores actions the pattern does not match, and quiet patterns entirely', () => {
		const rates = { 'access_request.pending': HIGH_FREQUENCY_WEEKLY_EVENTS * 10 };

		expect(highFrequencyPatterns(['document.*', 'access_grant.revoked'], rates)).toEqual([]);
	});
});
