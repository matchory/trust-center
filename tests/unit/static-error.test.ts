import { describe, expect, it } from 'vitest';
import { staticErrorResponse } from '../../src/lib/server/http/static-error';

describe('staticErrorResponse', () => {
	it('fills src/error.html, escaped, and is never stored', async () => {
		const response = staticErrorResponse(404, 'Locale "<x>" is not enabled', false);
		expect(response.status).toBe(404);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
		const body = await response.text();
		expect(body).toContain('<title>404 – Trust Center</title>');
		expect(body).toContain('Locale &quot;&lt;x&gt;&quot; is not enabled');
		expect(body).not.toContain('%sveltekit');
	});

	it('reads no replacement pattern in a message', async () => {
		const body = await staticErrorResponse(404, 'a $& b $1 c', false).text();
		expect(body).toContain('a $&amp; b $1 c');
	});

	it('answers a data request in the shape SvelteKit gives one', async () => {
		const response = staticErrorResponse(404, 'gone', true);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toEqual({ message: 'gone' });
	});
});
