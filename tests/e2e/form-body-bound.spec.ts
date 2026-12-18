import { expect, test } from './fixtures';

// One anonymous request must not hold the process. A body of value-less
// fields costs the runtime's urlencoded parser time quadratic in their number,
// and the token endpoint parses before it checks anything; about a megabyte is
// seconds of a blocked event loop today, and a few hundred bytes is all a token
// request needs. Bounded on purpose: the size here stalls a shared server for
// seconds at most, never minutes.
//
// Tracing is off because it records every request body, and serialising a
// megabyte for the trace takes the test runner seconds before a byte reaches
// the server: with it on, this case measured the recorder, and its probe ran
// before the body had even arrived, so it could not have failed. Playwright
// allows that option only for a whole file, hence a file of its own.
test.use({ trace: 'off' });

test('one anonymous form body does not stall the server for anyone else', async ({ request }) => {
	const body = 'grant_type=x&' + 'a&'.repeat(512 * 1024);
	const healthy = await request.get('/healthz');
	expect(healthy.status()).toBe(200);

	const started = Date.now();
	const token = request.post('/oauth/token', {
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		data: body,
		timeout: 60_000
	});
	// Once the body is on its way, a second visitor's request.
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
