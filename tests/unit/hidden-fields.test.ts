import { describe, expect, it } from 'vitest';
import { postedTiers } from '../../src/lib/server/access/rules';
import { readExpiry, readPrincipalForm } from '../../src/routes/(admin)/admin/api-clients/shared';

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

	it('drops an expiry date whose box is not ticked, and refuses a ticked one without a date', () => {
		const form = new FormData();
		form.set('expiresAt', '2999-01-01');
		expect(readExpiry(form)).toBeNull();
		form.set('expires', 'on');
		expect(readExpiry(form)).toEqual(new Date('2999-01-01T23:59:59.999Z'));
		form.set('expiresAt', '');
		expect(readExpiry(form)).toBe('invalid');
	});
});
