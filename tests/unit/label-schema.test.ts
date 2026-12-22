import { describe, expect, it } from 'vitest';
import { labelSchema, labelUpdateSchema } from '../../src/lib/server/access/labels';

describe('labelSchema', () => {
	it('makes the key from the name when none is given', () => {
		expect(labelSchema.parse({ name: 'Key Account Kunde', key: '', description: '' })).toEqual({
			name: 'Key Account Kunde',
			key: 'key-account-kunde',
			description: null
		});
	});

	it('keeps a key the operator typed, lowercased', () => {
		expect(labelSchema.parse({ name: 'Partner', key: 'CRM_partner', description: 'x' })).toEqual({
			name: 'Partner',
			key: 'crm_partner',
			description: 'x'
		});
	});

	it('refuses a missing name on name, and a name with nothing to make a key from on key', () => {
		const noName = labelSchema.safeParse({ name: '  ', key: 'k', description: '' });
		expect(noName.success).toBe(false);
		expect(noName.error?.issues[0]?.path[0]).toBe('name');

		const noKey = labelSchema.safeParse({ name: '!!!', key: '', description: '' });
		expect(noKey.success).toBe(false);
		expect(noKey.error?.issues[0]?.path[0]).toBe('key');
	});

	it('refuses a typed key the pattern does not allow, such as one with a dot', () => {
		expect(labelSchema.safeParse({ name: 'A', key: 'a.b', description: '' }).success).toBe(false);
	});

	it('an update carries no key', () => {
		expect(labelUpdateSchema.parse({ name: ' Neu ', key: 'x', description: '' })).toEqual({
			name: 'Neu',
			description: null
		});
	});
});
