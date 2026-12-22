import { describe, expect, it } from 'vitest';
import { DOCUMENT_TIERS, GATED_TIERS } from '../../src/lib/content-types';
import { SCOPE_TIERS } from '../../src/lib/access-types';
import { PHASE_TIERS } from '../../src/lib/server/access/scope';
import { PORTAL_TIERS } from '../../src/lib/server/content/documents';
import { GATED_TIERS as SERVED_GATED_TIERS } from '../../src/lib/server/delivery/serve';

// The gated routes and the portal header's "Your documents" check read one
// list; the portal lists every gated tier and the public one besides.
describe('gated tiers', () => {
	it('is one list, shared by delivery and content', () => {
		expect(SERVED_GATED_TIERS).toBe(GATED_TIERS);
	});

	it('is what a scope may name and a request may ask for', () => {
		expect(SCOPE_TIERS).toBe(GATED_TIERS);
		expect(PHASE_TIERS).toBe(GATED_TIERS);
	});

	it('names every tier but public, and the portal lists exactly those plus public', () => {
		expect([...GATED_TIERS].sort()).toEqual(DOCUMENT_TIERS.filter((t) => t !== 'public').sort());
		expect([...PORTAL_TIERS].sort()).toEqual(['public', ...GATED_TIERS].sort());
	});
});
