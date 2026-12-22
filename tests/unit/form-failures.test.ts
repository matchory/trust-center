import { describe, expect, it } from 'vitest';
import { slugError, textError } from '../../src/lib/admin/form-failures';
import { m } from '../../src/lib/paraglide/messages.js';

describe('slugError', () => {
	it('says taken for a duplicate, the page’s own sentence otherwise, nothing for another field', () => {
		const otherwise = 'page-specific';
		expect(slugError({ field: 'slug', message: 'duplicate' }, otherwise)).toBe(
			m.admin_error_slug_taken()
		);
		expect(slugError({ field: 'slug' }, otherwise)).toBe(otherwise);
		expect(slugError({ field: 'title', message: 'duplicate' }, otherwise)).toBeNull();
		expect(slugError(null, otherwise)).toBeNull();
	});
});

describe('textError', () => {
	const optional = { max: 200, required: false };
	const required = { max: 200, required: true };

	it('names the bound for a text past it, never "required"', () => {
		const said = textError({ field: 'issuer', message: 'too-long' }, 'issuer', optional);
		expect(said).toBe(m.admin_error_too_long({ max: (200).toLocaleString() }));
		expect(said).not.toBe(m.admin_error_required());
	});

	it('names a control character for nul', () => {
		expect(textError({ field: 'issuer', message: 'nul' }, 'issuer', optional)).toBe(
			m.admin_error_nul()
		);
	});

	it('says a translation cannot be removed by emptying it', () => {
		expect(textError({ field: 'title', message: 'not-removable' }, 'title', required)).toBe(
			m.admin_error_not_removable()
		);
	});

	it('calls only a field that must be filled required', () => {
		expect(textError({ field: 'framework' }, 'framework', required)).toBe(m.admin_error_required());
		expect(textError({ field: 'issuer' }, 'issuer', optional)).toBe(m.admin_error_invalid());
	});

	it('says nothing about another field or no refusal', () => {
		expect(textError({ field: 'framework', message: 'too-long' }, 'issuer', optional)).toBeNull();
		expect(textError(null, 'issuer', optional)).toBeNull();
	});
});
