import { describe, expect, it } from 'vitest';
import { postedTiers } from '../../src/lib/server/access/rules';
import { readPrincipalForm } from '../../src/routes/(admin)/admin/api-clients/shared';

/**
 * The console hides a field that has no meaning in the current choice (a
 * rule's tiers unless it approves automatically, an API client's labels
 * without `facts:write`), and a hidden box still ticked is still posted. The
 * parse is what keeps it from being stored, with or without JavaScript.
 */
describe('fields the form hides are not stored', () => {
	it('drops the tiers of a rule that does not approve automatically', () => {
		expect(postedTiers('review', ['request'])).toEqual([]);
		expect(postedTiers('deny', ['request'])).toEqual([]);
		expect(postedTiers('auto_approve', ['request'])).toEqual(['request']);
	});

	it("drops an API client's labels unless it may report facts", () => {
		const label = '7b0e3c0e-3b8f-4b2a-9a59-6a4f3c1d2e10';
		const form = (scopes: string[]) => {
			const data = new FormData();
			data.set('name', 'Sync');
			data.set('description', '');
			for (const scope of scopes) data.append('scopes', scope);
			data.append('labelIds', label);
			return data;
		};
		expect(readPrincipalForm(form(['content:read'])).data?.labelIds).toEqual([]);
		expect(readPrincipalForm(form(['facts:write'])).data?.labelIds).toEqual([label]);
	});
});
