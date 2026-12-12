import { describe, expect, it } from 'vitest';
import { slugError } from '../../src/lib/admin/form-failures';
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
