import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The sign-in callback is a URL anyone can call with no session, and each
 * failure it records is a row that is never deleted and is copied to the audit
 * sink. What it records has to be bounded by something the caller cannot
 * reset: an allowance per client address, and lengths on what the URL and
 * the headers carry.
 */
const BASE = 'https://trust.example.com';

// The identity provider refuses every code: what a replayed one meets. A
// sign-in starts without asking it for its discovery document.
vi.mock('../../src/lib/server/auth/oidc', async (original) => ({
	...(await original<typeof import('../../src/lib/server/auth/oidc')>()),
	beginLogin: async () => ({
		url: new URL('https://idp.example.com/authorize'),
		state: 'state',
		codeVerifier: 'verifier'
	}),
	completeLogin: async () => {
		throw new Error('invalid_grant');
	}
}));

/** A sign-in this browser started: the flow cookies, and their state in the URL. */
const FLOW = { '__Host-tc_oidc_state': 'started', '__Host-tc_oidc_verifier': 'verifier' };

/** The allowance every address shares for one kind of failure, and a way to spend it. */
async function shared(kind: 'open' | 'flow') {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { rateLimit } = await import('../../src/lib/server/db/schema');
	const { rateLimitKey } = await import('../../src/lib/server/ratelimit');
	const key = rateLimitKey(`sso-failure:${kind}-all`, 'all');
	return {
		exhaust: () => getDb().insert(rateLimit).values({ key, windowStart: new Date(), count: 1000 }),
		clear: () => getDb().delete(rateLimit).where(eq(rateLimit.key, key))
	};
}

/** Every `staff.login_failures_suppressed` event of `kind` written since `from`. */
async function suppressed(kind: 'open' | 'flow', from: Date) {
	const { getDb } = await import('../../src/lib/server/db/instance');
	const { auditEvent } = await import('../../src/lib/server/db/schema');
	const rows = await getDb()
		.select({ meta: auditEvent.meta, at: auditEvent.at })
		.from(auditEvent)
		.where(eq(auditEvent.action, 'staff.login_failures_suppressed'));
	return rows.filter((row) => row.at >= from && (row.meta as { kind: string }).kind === kind);
}

afterEach(async () => {
	for (const kind of ['open', 'flow'] as const) await (await shared(kind)).clear();
});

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

	// Junk anyone can send with nothing must not use up the record of what
	// fails past the state check: a replayed code is what a review looks for.
	it('that anyone can send do not use up the record of a code that failed', async () => {
		const ua = `replay-${randomUUID()}`;
		const from = address();

		for (let i = 0; i < 12; i++) await callback('error=access_denied', { address: from, ua });
		expect(
			await callback('code=stolen&state=started', { address: from, ua, cookies: FLOW })
		).toMatchObject({ status: 303, location: '/de/auth/sso/failed?reason=exchange' });

		const reasons = (await failures(ua)).map((row) => (row.meta as { reason: string }).reason);
		expect(reasons.filter((reason) => reason === 'idp_error')).toHaveLength(10);
		expect(reasons.filter((reason) => reason === 'code_exchange_failed')).toHaveLength(1);
	});

	// Every address has its own ten, so a routed /48 has 65,536 of them: those
	// anyone can send share one allowance besides.
	it('that anyone can send stop being recorded past the allowance of all addresses', async () => {
		const ua = `swarm-${randomUUID()}`;
		const from = new Date(Date.now() - 1000);
		await (await shared('open')).exhaust();

		for (let i = 0; i < 3; i++) {
			expect(await callback('error=access_denied', { address: address(), ua })).toMatchObject({
				status: 303,
				location: '/de/auth/sso/failed?reason=idp'
			});
		}
		expect(await failures(ua)).toEqual([]);
		// Once, at the first failure past it, so a review sees recording stop.
		expect(await suppressed('open', from)).toEqual([
			expect.objectContaining({ meta: { kind: 'open', limit: 1000 } })
		]);

		// What fails past the state check has an allowance of its own.
		await callback('code=stolen&state=started', { address: address(), ua, cookies: FLOW });
		expect(await failures(ua)).toHaveLength(1);
	});

	// Flow cookies cost a sign-in start, but starts are only limited per
	// address: past the allowance of all addresses, nothing more is recorded.
	it('past the state check stop being recorded past the allowance of all addresses', async () => {
		const ua = `flow-swarm-${randomUUID()}`;
		const from = new Date(Date.now() - 1000);
		await (await shared('flow')).exhaust();

		for (let i = 0; i < 3; i++) {
			expect(
				await callback('code=stolen&state=started', { address: address(), ua, cookies: FLOW })
			).toMatchObject({ status: 303, location: '/de/auth/sso/failed?reason=exchange' });
		}
		expect(await failures(ua)).toEqual([]);
		expect(await suppressed('flow', from)).toHaveLength(1);
	});

	// Cut by UTF-16 unit, the emoji at the boundary leaves half a surrogate
	// pair, and a NUL is no JSON text either: Postgres refuses the `jsonb`, and
	// the refusal would be a 500 instead of the failure page.
	it('keep whole characters and no NUL', async () => {
		const ua = `emoji-${randomUUID()}`;
		const query = new URLSearchParams({
			error: `\u0000${'e'.repeat(63)}\u{1F600}`,
			error_description: `${'d'.repeat(255)}\u{1F600}tail`
		});

		expect(await callback(query.toString(), { address: address(), ua })).toMatchObject({
			status: 303,
			location: '/de/auth/sso/failed?reason=idp'
		});

		const [row] = await failures(ua);
		const meta = row!.meta as { error: string; errorDescription: string };
		expect(meta.error).toBe(`${'e'.repeat(63)}\u{1F600}`);
		expect(meta.errorDescription).toBe(`${'d'.repeat(255)}\u{1F600}`);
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

	// Cookies that lapsed at the IdP and a code pushed into a browser that
	// never started a sign-in look the same: both are recorded, within the
	// allowances of what anyone can send.
	it('are recorded for a callback with no flow cookie, as with another state', async () => {
		const ua = `no-flow-${randomUUID()}`;

		expect(await callback('code=forged&state=forged', { address: address(), ua })).toMatchObject({
			status: 303,
			location: '/de/auth/sso/failed?reason=expired'
		});
		await callback('code=forged&state=older', {
			address: address(),
			ua,
			cookies: { '__Host-tc_oidc_state': 'newer', '__Host-tc_oidc_verifier': 'verifier' }
		});
		expect((await failures(ua)).map((row) => (row.meta as { reason: string }).reason)).toEqual([
			'state_mismatch',
			'state_mismatch'
		]);
	});
});

describe('starting a sign-in', () => {
	async function start(from: string) {
		const { GET } = await import('../../src/routes/auth/sso/login/+server');
		const url = new URL(`${BASE}/auth/sso/login`);
		try {
			await GET({
				url,
				request: new Request(url),
				cookies: { get: () => undefined, set: () => {}, delete: () => {} },
				locals: { locale: 'de' },
				getClientAddress: () => from
			} as never);
			throw new Error('a sign-in start answers by redirecting');
		} catch (thrown) {
			return thrown as { status: number; location: string };
		}
	}

	// Each start mints the cookies that let a callback reach the IdP's token
	// endpoint, so one address may start only so many.
	it('is refused past thirty in ten minutes from one address, without the IdP', async () => {
		const from = address();
		for (let i = 0; i < 30; i++) {
			expect(await start(from)).toMatchObject({
				status: 303,
				location: 'https://idp.example.com/authorize'
			});
		}
		expect(await start(from)).toMatchObject({
			status: 303,
			location: '/de/auth/sso/failed?reason=throttled'
		});
		expect(await start(address())).toMatchObject({ location: 'https://idp.example.com/authorize' });
	});
});
