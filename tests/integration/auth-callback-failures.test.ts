import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * The sign-in callback is a URL anyone can call with no session, and each
 * failure it records is a row that is never deleted and is copied to the audit
 * sink. What it records has to be bounded by something the caller cannot
 * reset: an allowance per client address, and lengths on what the URL and
 * the headers carry.
 */
const BASE = 'https://trust.example.com';

beforeAll(() => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: BASE,
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
});

/** An address of this test's own, so no other case's failures count against it. */
function address(): string {
	const bytes = randomUUID().replace(/-/g, '').slice(0, 8);
	return `2001:db8:${bytes.slice(0, 4)}:${bytes.slice(4)}::1`;
}

async function callback(
	query: string,
	opts: { address: string; ua: string; cookies?: Record<string, string> }
) {
	const { GET } = await import('../../src/routes/auth/sso/callback/+server');
	const url = new URL(`${BASE}/auth/sso/callback?${query}`);
	try {
		await GET({
			url,
			request: new Request(url, { headers: { 'user-agent': opts.ua } }),
			cookies: {
				get: (name: string) => opts.cookies?.[name],
				set: () => {},
				delete: () => {}
			},
			locals: { locale: 'de' },
			getClientAddress: () => opts.address
		} as never);
		throw new Error('the callback answers by redirecting');
	} catch (thrown) {
		return thrown as { status: number; location: string };
	}
}

async function failures(ua: string) {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { auditEvent } = await import('../../src/lib/server/db/schema');
	return getDb()
		.select({ ua: auditEvent.ua, meta: auditEvent.meta })
		.from(auditEvent)
		.where(and(eq(auditEvent.ua, ua), eq(auditEvent.action, 'staff.login_failed')));
}

describe('the sign-in callback’s failures', () => {
	it('are recorded ten an hour per address, and every one is still answered', async () => {
		const ua = `budget-${randomUUID()}`;
		const from = address();

		for (let i = 0; i < 13; i++) {
			expect(await callback(`error=access_denied&n=${i}`, { address: from, ua })).toMatchObject({
				status: 303,
				location: '/de/auth/sso/failed?reason=idp'
			});
		}

		expect(await failures(ua)).toHaveLength(10);
		// Another address has an allowance of its own.
		await callback('error=access_denied', { address: address(), ua });
		expect(await failures(ua)).toHaveLength(11);
	});

	it('keep only so much of what the URL and the user agent say', async () => {
		const ua = `long-${randomUUID()}-${'u'.repeat(4000)}`;
		const query = new URLSearchParams({
			error: 'e'.repeat(1000),
			error_description: 'd'.repeat(10_000)
		});

		await callback(query.toString(), { address: address(), ua });

		const { getDb } = await import('../../src/lib/server/db/instance');
		const { auditEvent } = await import('../../src/lib/server/db/schema');
		const [row] = await getDb()
			.select({ ua: auditEvent.ua, meta: auditEvent.meta })
			.from(auditEvent)
			.where(and(eq(auditEvent.ua, ua.slice(0, 512)), eq(auditEvent.action, 'staff.login_failed')));
		expect(row).toBeDefined();
		const meta = row!.meta as { error: string; errorDescription: string };
		expect(meta.error).toBe('e'.repeat(64));
		expect(meta.errorDescription).toBe('d'.repeat(256));
	});

	it('are not recorded for a callback no sign-in here started', async () => {
		const ua = `no-flow-${randomUUID()}`;

		expect(await callback('code=forged&state=forged', { address: address(), ua })).toMatchObject({
			status: 303,
			location: '/de/auth/sso/failed?reason=expired'
		});
		expect(await failures(ua)).toEqual([]);

		// One that did start here, and came back with another state, is.
		await callback('code=forged&state=older', {
			address: address(),
			ua,
			cookies: { '__Host-tc_oidc_state': 'newer', '__Host-tc_oidc_verifier': 'verifier' }
		});
		expect((await failures(ua)).map((row) => (row.meta as { reason: string }).reason)).toEqual([
			'state_mismatch'
		]);
	});
});
