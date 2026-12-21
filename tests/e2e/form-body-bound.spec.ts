import { expect, test } from './fixtures';

// Tracing records every request body, and serialising a megabyte delays the
// send so the probe below runs too early to fail. Only settable per file.
test.use({ trace: 'off' });

test('one anonymous form body does not stall the server for anyone else', async ({ request }) => {
	const body = 'grant_type=x&' + 'a&'.repeat(512 * 1024);
	const healthy = await request.get('/healthz');
	expect(healthy.status()).toBe(200);

	const started = Date.now();
	const token = request.post('/auth/oauth/token', {
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		data: body,
		timeout: 60_000
	});
	await new Promise((resolve) => setTimeout(resolve, 250));
	const probeStarted = Date.now();
	const probe = await request.get('/healthz', { timeout: 60_000 });
	const probeMs = Date.now() - probeStarted;
	const answered = await token;
	const tokenMs = Date.now() - started;

	expect(probe.status()).toBe(200);
	expect(answered.status()).toBeGreaterThanOrEqual(400);
	expect({ probeMs: probeMs < 1_000 ? 'under 1s' : `${probeMs} ms` }).toEqual({
		probeMs: 'under 1s'
	});
	expect({ tokenMs: tokenMs < 1_000 ? 'under 1s' : `${tokenMs} ms` }).toEqual({
		tokenMs: 'under 1s'
	});
});
