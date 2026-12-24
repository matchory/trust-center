import { describe, expect, it } from 'vitest';
import { isCrossSiteFormRequest } from '../../src/lib/server/http/csrf';

const SELF = 'https://trust.example';

function forbidden(
	init: { method?: string; contentType?: string | null; origin?: string | null },
	routeId: string | null = '/(portal)/request'
): boolean {
	const headers = new Headers();
	const contentType =
		init.contentType === undefined ? 'application/x-www-form-urlencoded' : init.contentType;
	if (contentType !== null) headers.set('content-type', contentType);
	if (init.origin) headers.set('origin', init.origin);
	return isCrossSiteFormRequest({
		method: init.method ?? 'POST',
		headers,
		selfOrigin: SELF,
		routeId
	});
}

describe('isCrossSiteFormRequest', () => {
	it('lets a form through from the app itself', () => {
		expect(forbidden({ origin: SELF })).toBe(false);
	});

	it('refuses a form from another origin', () => {
		expect(forbidden({ origin: 'https://evil.example' })).toBe(true);
	});

	it('refuses a form with no Origin at all', () => {
		expect(forbidden({ origin: null })).toBe(true);
	});

	it('compares the whole origin: scheme, host and port', () => {
		expect(forbidden({ origin: 'http://trust.example' })).toBe(true);
		expect(forbidden({ origin: 'https://trust.example:8443' })).toBe(true);
		expect(forbidden({ origin: 'https://trust.example.evil.example' })).toBe(true);
		expect(forbidden({ origin: 'null' })).toBe(true);
	});

	it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('covers %s', (method) => {
		expect(forbidden({ method, origin: 'https://evil.example' })).toBe(true);
		expect(forbidden({ method, origin: SELF })).toBe(false);
	});

	it.each(['GET', 'HEAD', 'OPTIONS'])('leaves %s alone', (method) => {
		expect(forbidden({ method, origin: 'https://evil.example' })).toBe(false);
	});

	it.each([
		'application/x-www-form-urlencoded',
		'multipart/form-data; boundary=x',
		'text/plain',
		'application/x-sveltekit-formdata',
		'text/ping',
		'TEXT/PLAIN; charset=utf-8',
		' Multipart/Form-Data ;boundary=x'
	])('covers the content type %s', (contentType) => {
		expect(forbidden({ contentType, origin: 'https://evil.example' })).toBe(true);
	});

	it('covers a body sent with no content type, or an empty one', () => {
		expect(forbidden({ contentType: null, origin: 'https://evil.example' })).toBe(true);
		expect(forbidden({ contentType: '', origin: 'https://evil.example' })).toBe(true);
	});

	it('leaves a content type alone that a browser cannot send cross-site without a preflight', () => {
		expect(forbidden({ contentType: 'application/json', origin: 'https://evil.example' })).toBe(
			false
		);
		expect(forbidden({ contentType: 'application/json', origin: null })).toBe(false);
	});

	it.each(['/auth/oauth/token', '/auth/oauth/revoke'])('exempts %s, whoever asks', (routeId) => {
		expect(forbidden({ origin: null }, routeId)).toBe(false);
		expect(forbidden({ origin: 'https://evil.example' }, routeId)).toBe(false);
	});

	it('exempts no other route, and no unmatched one', () => {
		for (const routeId of [
			null,
			'/auth/oauth/authorize',
			'/auth/oauth/token/more',
			'/mcp',
			'/(admin)/admin/oauth/consent',
			'/(admin)/admin/agents'
		]) {
			expect(forbidden({ origin: null }, routeId), String(routeId)).toBe(true);
		}
	});

	it('a DELETE with no content type and no Origin to /api/v2/[...path] is not refused', () => {
		const bare = { method: 'DELETE', contentType: null, origin: null };
		expect(forbidden(bare, '/api/v2/[...path]')).toBe(false);
		expect(forbidden(bare, '/(admin)/admin/controls/[id=uuid]')).toBe(true);
	});

	it('a DELETE with no content type and no Origin to a SCIM group is not refused, to a user it is', () => {
		const bare = { method: 'DELETE' };
		expect(forbidden(bare, '/auth/scim/Groups/[id=uuid]')).toBe(false);
		expect(forbidden(bare, '/auth/scim/Users/[id=uuid]')).toBe(true);
	});

	it('a multipart upload with no Origin to /api/v2/[...path] is not refused', () => {
		const upload = { contentType: 'multipart/form-data; boundary=x', origin: null };
		expect(forbidden(upload, '/api/v2/[...path]')).toBe(false);
	});
});
