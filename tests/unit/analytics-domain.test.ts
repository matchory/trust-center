import { describe, expect, it } from 'vitest';
import { COMPANY_DOMAIN } from '../../src/lib/server/analytics';

/** An empty segment would match the erased requesters, whose `company_domain` is ''. */
describe('COMPANY_DOMAIN', () => {
	it.each(['acme.example', 'sub.acme.example', 'a.b.c.example', 'ACME.example', 'ac-me.example'])(
		'accepts %s',
		(domain) => {
			expect(COMPANY_DOMAIN.test(domain)).toBe(true);
		}
	);

	it.each([
		['', 'an empty segment — it matches every erased requester'],
		['localhost', 'a single label — no dot, so no domain'],
		['acme..example', 'an empty label between two dots'],
		['.acme.example', 'a leading empty label'],
		['acme.example.', 'a trailing empty label'],
		['*.acme.example', 'a wildcard'],
		['-acme.example', 'a label starting with a hyphen'],
		['acme-.example', 'a label ending with a hyphen'],
		['acme example', 'a space'],
		['acme.example/report', 'a path separator'],
		['acme.example\n', 'a trailing newline']
	])('rejects %j: %s', (domain) => {
		expect(COMPANY_DOMAIN.test(domain)).toBe(false);
	});
});
