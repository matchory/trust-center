import { describe, expect, it } from 'vitest';
import { errorKind } from '../../src/lib/error-kind';

describe('errorKind', () => {
	it('names a 404 and a 403 for what they are', () => {
		expect(errorKind(404)).toBe('not-found');
		expect(errorKind(403)).toBe('forbidden');
	});

	it('leaves any other 4xx to the message the route chose', () => {
		for (const status of [400, 410, 413, 429]) expect(errorKind(status)).toBe('refused');
	});

	it('calls a 5xx, and anything out of range, a fault', () => {
		for (const status of [500, 502, 503, 200, 0]) expect(errorKind(status)).toBe('fault');
	});
});
