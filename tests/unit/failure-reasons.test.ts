import { afterEach, describe, expect, it } from 'vitest';
import { sinkLastError, testSendFailure } from '../../src/lib/admin/failure-reasons';
import { DELIVERY_ERROR_REASONS } from '../../src/lib/server/db/schema/egress';
import { SHIPMENT_ERROR_REASONS } from '../../src/lib/server/db/schema/auditsink';
import { getLocale, overwriteGetLocale } from '../../src/lib/paraglide/runtime.js';

// The unit suite runs outside `hooks.server.ts`'s AsyncLocalStorage, so the
// locale is pinned per case; restoring the original keeps it from leaking.
const originalGetLocale = getLocale;

afterEach(() => {
	overwriteGetLocale(originalGetLocale);
});

/*
 * The `Record`s behind both renderers are exhaustive, so a missing reason is
 * already a type error. What the types cannot see is the rendered line: that
 * the token survives verbatim in every locale — it is the docs' lookup key —
 * and that a sentence stands in front of it rather than the token alone.
 */
describe.each(['en', 'de'] as const)('failure reasons in %s', (locale) => {
	const lines = () => [
		...DELIVERY_ERROR_REASONS.map((reason) => [reason, testSendFailure(reason, null)] as const),
		...SHIPMENT_ERROR_REASONS.map((reason) => [reason, sinkLastError(reason, null)] as const)
	];

	it('renders every reason as a sentence followed by its token', () => {
		overwriteGetLocale(() => locale);

		for (const [reason, line] of lines()) {
			expect(line).toMatch(new RegExp(`\\. \\(${reason}\\)$`));
			// More than the frame and the token: the explanation is there.
			expect(line.replace(`(${reason})`, '').length).toBeGreaterThan(30);
		}
	});

	it('carries the status code next to the token when there is one', () => {
		overwriteGetLocale(() => locale);

		expect(testSendFailure('http_status', 503)).toMatch(/\(http_status, HTTP 503\)$/);
		expect(sinkLastError('permission', 403)).toMatch(/\(permission, HTTP 403\)$/);
	});
});
