import { expect, test } from './fixtures';

test('the health endpoint answers in place, uncached', async ({ request }) => {
	// Unprefixed: an orchestrator's check follows no redirect and would read a 302 as healthy.
	const response = await request.get('/healthz', { maxRedirects: 0 });

	expect(response.status()).toBe(200);
	expect(await response.text()).toBe('ok\n');
	expect(response.headers()['cache-control']).toBe('no-store');
});
