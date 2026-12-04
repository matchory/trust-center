import { describe, expect, it } from 'vitest';
import { COMPANY_DOMAIN } from '../../src/lib/server/analytics';

/**
 * The grammar the company page and the report endpoint both validate their path
 * segment against. It was copied into both routes and pinned by nothing, while
 * the constant it was copied *from* — `RULE_PATTERN` — is treated as
 * load-bearing and has its own test. This is that test for this copy, now that
 * there is only one.
 *
 * What it is protecting: an empty or otherwise degenerate segment reaching
 * `companyDetail` would match the erased requesters whose `company_domain` is
 * `''`, and assemble a report about exactly the people who asked to be
 * forgotten.
 */
describe('COMPANY_DOMAIN', () => {
	it.each(['acme.example', 'sub.acme.example', 'a.b.c.example', 'ACME.example', 'ac-me.example'])(
		'accepts %s',
		(domain) => {
			expect(COMPANY_DOMAIN.test(domain)).toBe(true);
		}
	);

	it.each([
		// The two the routes exist to refuse.
		['', 'an empty segment — it matches every erased requester'],
		['localhost', 'a single label — no dot, so no domain'],
		['acme..example', 'an empty label between two dots'],
		['.acme.example', 'a leading empty label'],
		['acme.example.', 'a trailing empty label'],
		// `RULE_PATTERN` admits this one; a company domain is not a pattern.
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
