import { describe, expect, it } from 'vitest';
import { isActivatable } from '../../src/lib/server/nda/activation';

const now = new Date('2026-06-01T12:00:00Z');
const past = new Date('2026-05-01T12:00:00Z');
const future = new Date('2026-07-01T12:00:00Z');

const inert = {
	expiresAt: null,
	revokedAt: null,
	closedAt: null,
	acceptanceDueAt: future,
	required: ['acme']
};

describe('the activation predicate', () => {
	it('activates when every required agreement is satisfied', () => {
		expect(isActivatable(inert, new Set(['acme']), now)).toBe(true);
	});

	it('does not activate with a requirement outstanding', () => {
		expect(isActivatable(inert, new Set(), now)).toBe(false);
	});

	it('does not activate a grant that already has a clock', () => {
		expect(isActivatable({ ...inert, expiresAt: future }, new Set(['acme']), now)).toBe(false);
	});

	it('does not resurrect a grant past its acceptance deadline', () => {
		// A lapsed approval keeps a null `expires_at`, so a later acceptance would make it live again.
		expect(isActivatable({ ...inert, acceptanceDueAt: past }, new Set(['acme']), now)).toBe(false);
	});

	it('does not resurrect a revoked grant', () => {
		// Activation would write an expiry onto a revoked grant.
		expect(isActivatable({ ...inert, revokedAt: past }, new Set(['acme']), now)).toBe(false);
	});

	it('does not resurrect a closed grant', () => {
		expect(isActivatable({ ...inert, closedAt: past }, new Set(['acme']), now)).toBe(false);
	});

	it('ignores a waived requirement, because it is not required', () => {
		expect(isActivatable({ ...inert, required: [] }, new Set(), now)).toBe(true);
	});
});
