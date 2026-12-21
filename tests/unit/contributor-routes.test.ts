import { describe, expect, it } from 'vitest';
import { contributorMayReach } from '../../src/lib/server/auth/contributor-routes';

describe('contributorMayReach', () => {
	it('reaches the library, agents, consent, the theme switch and the refusal page', () => {
		for (const id of [
			'/(admin)/admin/library',
			'/(admin)/admin/agents',
			'/(admin)/admin/oauth/consent',
			'/(admin)/admin/theme',
			'/(admin)/admin/refused'
		]) {
			expect(contributorMayReach(id), id).toBe(true);
		}
	});

	it('reaches nothing else under the console', () => {
		for (const id of [
			'/(admin)/admin',
			'/(admin)/admin/requests',
			'/(admin)/admin/faq/[id=uuid]',
			'/(admin)/admin/settings/access'
		]) {
			expect(contributorMayReach(id), id).toBe(false);
		}
	});

	// The hook asks only for `/(admin)/` ids; anything else is not this
	// function's to refuse, and saying so keeps a caller from mistaking a false
	// for "outside the console".
	it('is not a gate outside the console', () => {
		expect(contributorMayReach('/(portal)/[[locale]]')).toBe(true);
		expect(contributorMayReach('/(portal)/[[locale]]/documents')).toBe(true);
		expect(contributorMayReach(null)).toBe(true);
	});
});
