import { afterEach, describe, expect, it } from 'vitest';
import { sinkLastError, testSendFailure } from '../../src/lib/admin/failure-reasons';
import { DELIVERY_ERROR_REASONS } from '../../src/lib/server/db/schema/egress';
import { SHIPMENT_ERROR_REASONS } from '../../src/lib/server/db/schema/auditsink';
import { getLocale, overwriteGetLocale } from '../../src/lib/paraglide/runtime.js';

// The locale is pinned per case: outside the hook's AsyncLocalStorage the environment would decide.
const originalGetLocale = getLocale;

afterEach(() => {
	overwriteGetLocale(originalGetLocale);
});

describe.each(['en', 'de'] as const)('failure reasons in %s', (locale) => {
	const lines = () => [
		...DELIVERY_ERROR_REASONS.map((reason) => [reason, testSendFailure(reason, null)] as const),
		...SHIPMENT_ERROR_REASONS.map((reason) => [reason, sinkLastError(reason, null)] as const)
	];

	it('renders every reason as a sentence followed by its token', () => {
		overwriteGetLocale(() => locale);

		for (const [reason, line] of lines()) {
			expect(line).toMatch(new RegExp(`\\. \\(${reason}\\)$`));
			expect(line.replace(`(${reason})`, '').length).toBeGreaterThan(30);
		}
	});

	it('carries the status code next to the token when there is one', () => {
		overwriteGetLocale(() => locale);

		expect(testSendFailure('http_status', 503)).toMatch(/\(http_status, HTTP 503\)$/);
		expect(sinkLastError('permission', 403)).toMatch(/\(permission, HTTP 403\)$/);
	});
});
