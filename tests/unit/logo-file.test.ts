import { describe, expect, it } from 'vitest';
import { logoFileProblem } from '../../src/lib/admin/logo-file';
import { LOGO_CONTENT_TYPES } from '../../src/lib/content-types';

describe('logoFileProblem', () => {
	it('accepts every type the server accepts, up to the limit', () => {
		for (const type of LOGO_CONTENT_TYPES) {
			expect(logoFileProblem({ type, size: 1000 }, 1000)).toBeNull();
		}
	});

	it('refuses a type the server would refuse', () => {
		expect(logoFileProblem({ type: 'image/jpeg', size: 10 }, 1000)).toBe('type');
		expect(logoFileProblem({ type: '', size: 10 }, 1000)).toBe('type');
	});

	it('refuses a file over the limit, as the server does (strictly greater)', () => {
		expect(logoFileProblem({ type: 'image/png', size: 1001 }, 1000)).toBe('size');
	});
});
