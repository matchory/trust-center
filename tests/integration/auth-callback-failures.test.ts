import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const BASE = 'https://trust.example.com';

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

const FLOW = { '__Host-tc_oidc_state': 'started', '__Host-tc_oidc_verifier': 'verifier' };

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

function address(): string {
	const bytes = randomUUID().replace(/-/g, '').slice(0, 8);
	return `2001:db8:${bytes.slice(0, 4)}:${bytes.slice(4)}::1`;
}

async function callback(
	query: string,
	opts: {
		address: string;
		ua: string;
		cookies?: Record<string, string>;
		staff?: App.Locals['staff'];
	}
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
			locals: { locale: 'de', staff: opts.staff ?? null },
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
		await callback('error=access_denied', { address: address(), ua });
		expect(await failures(ua)).toHaveLength(11);
	});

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
		expect(await suppressed('open', from)).toEqual([
			expect.objectContaining({ meta: { kind: 'open', limit: 1000 } })
		]);

		await callback('code=stolen&state=started', { address: address(), ua, cookies: FLOW });
		expect(await failures(ua)).toHaveLength(1);
	});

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

	it('are recorded for a callback with no flow cookie, as with another state', async () => {
		const ua = `no-flow-${randomUUID()}`;

		expect(await callback('code=forged&state=forged', { address: address(), ua })).toMatchObject({
			status: 303,
			location: '/auth/sso/login?restarted=1'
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

const STAFF = { id: 'staff-1', email: 'a@example.test', name: 'A', role: 'admin' } as const;

describe('a callback whose flow has lapsed', () => {
	const RETURN = { '__Host-tc_oidc_return': '/de/admin/requests?status=open' };

	it('starts the sign-in over, for the page it was meant for', async () => {
		expect(
			await callback('code=c&state=older', { address: address(), ua: 'lapsed', cookies: RETURN })
		).toMatchObject({
			status: 303,
			location: '/auth/sso/login?restarted=1&returnTo=%2Fde%2Fadmin%2Frequests%3Fstatus%3Dopen'
		});
	});

	it('is refused when it was started over already', async () => {
		expect(
			await callback('code=c&state=older.restarted', { address: address(), ua: 'lapsed' })
		).toMatchObject({ status: 303, location: '/de/auth/sso/failed?reason=expired' });
	});

	it('goes on to the console for someone signed in meanwhile', async () => {
		const from = { address: address(), ua: 'lapsed', staff: STAFF };
		expect(await callback('code=c&state=older', from)).toMatchObject({ location: '/de/admin' });
		expect(await callback('code=c&state=older', { ...from, cookies: RETURN })).toMatchObject({
			location: '/de/admin/requests?status=open'
		});
	});
});

describe('starting a sign-in', () => {
	async function start(from: string, query = '', staff: App.Locals['staff'] = null) {
		const { GET } = await import('../../src/routes/auth/sso/login/+server');
		const url = new URL(`${BASE}/auth/sso/login${query}`);
		try {
			await GET({
				url,
				request: new Request(url),
				cookies: { get: () => undefined, set: () => {}, delete: () => {} },
				locals: { locale: 'de', staff },
				getClientAddress: () => from
			} as never);
			throw new Error('a sign-in start answers by redirecting');
		} catch (thrown) {
			return thrown as { status: number; location: string };
		}
	}

	it('sends someone already signed in to the console, or the console page asked for', async () => {
		expect(await start(address(), '', STAFF)).toMatchObject({ location: '/de/admin' });
		expect(await start(address(), '?returnTo=%2Fen%2Fadmin%2Fdocuments', STAFF)).toMatchObject({
			location: '/en/admin/documents'
		});
		expect(await start(address(), '?returnTo=https%3A%2F%2Fevil.example', STAFF)).toMatchObject({
			location: '/de/admin'
		});
	});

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
