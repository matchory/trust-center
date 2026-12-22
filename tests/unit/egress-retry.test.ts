import { describe, expect, it } from 'vitest';
import { backoffMinutes, classifyResponse, MAX_ATTEMPTS } from '../../src/lib/server/egress/client';

describe('classifyResponse', () => {
	it('retries a 5xx, a 408 and a 429', () => {
		for (const status of [408, 429, 500, 502, 503, 504]) {
			expect(classifyResponse(status, null).retryable, String(status)).toBe(true);
		}
	});

	it('is terminal on any other 4xx', () => {
		for (const status of [400, 401, 403, 404, 410, 422]) {
			expect(classifyResponse(status, null).retryable, String(status)).toBe(false);
		}
	});

	// A redirect could launder a denied destination into an allowed one.
	it('is terminal on any 3xx', () => {
		for (const status of [301, 302, 307, 308]) {
			expect(classifyResponse(status, null).retryable, String(status)).toBe(false);
		}
	});

	it('honours Retry-After on a 429, capped at fifteen minutes', () => {
		expect(classifyResponse(429, '30').retryAfterSeconds).toBe(30);
		expect(classifyResponse(429, '99999').retryAfterSeconds).toBe(900);
		expect(classifyResponse(429, 'not-a-number').retryAfterSeconds).toBeNull();
	});

	it('ignores Retry-After on a 5xx', () => {
		expect(classifyResponse(503, '600').retryAfterSeconds).toBeNull();
	});
});

describe('backoffMinutes', () => {
	it('is 1, 2, 4, 8 minutes and then gives up', () => {
		expect([1, 2, 3, 4].map(backoffMinutes)).toEqual([1, 2, 4, 8]);
		expect(MAX_ATTEMPTS).toBe(5);
	});
});
