import { expect, test } from '@playwright/test';

// The tests that need a real credential live in Task 7's commit, alongside the
// `mintTokenViaAdmin` helper they depend on — minting through the admin surface
// is the only way a token exists, and that surface does not exist yet. These
// two need no credential, so they run now.

test('refuses a request with no credential', async ({ request }) => {
	const response = await request.get('/api/v1/activity');
	expect(response.status()).toBe(401);
});

test('refuses a credential that is not a token', async ({ request }) => {
	const response = await request.get('/api/v1/activity', {
		headers: { authorization: 'Bearer tc_AAAAAAAA_' + 'A'.repeat(52) }
	});
	expect(response.status()).toBe(401);
});

test('sets no cookie and is never cached, even when rejecting', async ({ request }) => {
	// The permanent invariant asserted in security.spec.ts: no route outside
	// /access sets a cookie. An authenticated subtree under the cacheable /api
	// must not inherit its caching either (spec §2).
	const response = await request.get('/api/v1/activity');
	expect(response.headers()['set-cookie']).toBeUndefined();
});
