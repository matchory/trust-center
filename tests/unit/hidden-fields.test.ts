import { describe, expect, it } from 'vitest';
import { postedTiers } from '../../src/lib/server/access/rules';

describe('fields the form hides are not stored', () => {
	it('drops the tiers of a rule that does not approve automatically', () => {
		expect(postedTiers('review', ['request'])).toEqual([]);
		expect(postedTiers('deny', ['request'])).toEqual([]);
		expect(postedTiers('auto_approve', ['request'])).toEqual(['request']);
	});
});
