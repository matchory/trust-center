import { describe, expect, it } from 'vitest';
import { redirectForeignNavigation } from '../../src/lib/server/admin/guard';

const URL_ = new URL('https://trust.example.com/de/admin/audit/export');

function attempt(headers: Record<string, string>): unknown {
	try {
		redirectForeignNavigation(
			{
				request: new Request(URL_, { headers }),
				url: URL_,
				locals: { locale: 'de' } as App.Locals
			},
			'/admin/audit'
		);
		return 'answered';
	} catch (thrown) {
		return thrown;
	}
}

const SENT_AWAY = { status: 303, location: '/de/admin/audit' };

describe('a console download another site navigated to', () => {
	it('is judged by Sec-Fetch-Site where the browser sends it', () => {
		expect(attempt({ 'sec-fetch-site': 'cross-site' })).toMatchObject(SENT_AWAY);
		expect(attempt({ 'sec-fetch-site': 'same-site' })).toMatchObject(SENT_AWAY);
		expect(attempt({ 'sec-fetch-site': 'same-origin' })).toBe('answered');
		expect(attempt({ 'sec-fetch-site': 'none' })).toBe('answered');
		// The header the browser vouches for wins over one a page can shape.
		expect(
			attempt({ 'sec-fetch-site': 'same-origin', referer: 'https://elsewhere.example/' })
		).toBe('answered');
	});

	it('is judged by Referer where the browser sends no Sec-Fetch-Site', () => {
		expect(attempt({ referer: 'https://elsewhere.example/page' })).toMatchObject(SENT_AWAY);
		expect(attempt({ referer: 'https://eu.trust.example.com/' })).toMatchObject(SENT_AWAY);
		expect(attempt({ referer: 'not a url' })).toMatchObject(SENT_AWAY);
		expect(attempt({ referer: 'https://trust.example.com/de/admin/audit' })).toBe('answered');
	});

	it('is answered when the browser sends neither', () => {
		expect(attempt({})).toBe('answered');
	});
});
