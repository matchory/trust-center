import { expect, test } from './fixtures';

test('the health endpoint answers in place, uncached', async ({ request }) => {
	// Unprefixed on purpose: an orchestrator's check follows no redirect, and a
	// 302 to a locale would read as healthy without reaching the app at all.
	const response = await request.get('/healthz', { maxRedirects: 0 });

	expect(response.status()).toBe(200);
	expect(await response.text()).toBe('ok\n');
	expect(response.headers()['cache-control']).toBe('no-store');
});
