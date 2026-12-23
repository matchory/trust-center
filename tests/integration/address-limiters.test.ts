import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// The mocked limiter refuses only address keys, so each route stops there with nothing written
// and the refusal shows which limiter was reached.
const seen = vi.hoisted(() => ({ keys: [] as string[], headers: {} as Record<string, string> }));

vi.mock('../../src/lib/server/ratelimit', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/lib/server/ratelimit')>();
	return {
		...actual,
		consumeRateLimit: async (_db: unknown, input: { key: string }) => {
			const addressKeyed = /^[a-z-]+:ip:/.test(input.key);
			if (addressKeyed) seen.keys.push(input.key);
			// Not the window, so a route that hardcodes the window fails the Retry-After case.
			return { allowed: !addressKeyed, retryAfterSeconds: addressKeyed ? 37 : 0 };
		}
	};
});

beforeAll(() => {
	Object.assign(process.env, {
		DATABASE_URL: process.env.TEST_DATABASE_URL,
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de,en',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
});

interface Call {
	ip: string;
	path?: string;
	form?: Record<string, string | string[]>;
	locals?: Partial<App.Locals>;
	params?: Record<string, string>;
}

function event({ ip, path = '/de', form, locals = {}, params = {} }: Call) {
	const url = new URL(path, 'https://trust.example.com');
	let request = new Request(url);
	if (form) {
		const body = new FormData();
		for (const [name, value] of Object.entries(form)) {
			for (const each of [value].flat()) body.append(name, each);
		}
		request = new Request(url, { method: 'POST', body });
	}
	return {
		url,
		params,
		request,
		locals: { locale: 'de', pathLocale: 'de', requester: null, ...locals } as App.Locals,
		route: { id: null },
		getClientAddress: () => ip,
		setHeaders: (headers: Record<string, string>) => Object.assign(seen.headers, headers),
		parent: async () => ({})
	} as never;
}

const holder = { id: randomUUID(), email: 'limit@acme.example', name: 'L', company: 'Acme' };

const FAMILIES: Record<string, (ip: string) => Promise<unknown>> = {
	'download:ip': async (ip) => {
		const { GET } = await import('../../src/routes/api/documents/[fileId=uuid]/+server');
		return GET(event({ ip, params: { fileId: randomUUID() } }));
	},
	'download:ip (acceptance record)': async (ip) => {
		const { GET } =
			await import('../../src/routes/(portal)/access/records/[acceptanceId=uuid]/+server');
		return GET(event({ ip, params: { acceptanceId: randomUUID() } }));
	},
	'download-all:ip': async (ip) => {
		const { GET } = await import('../../src/routes/(portal)/access/documents/all/+server');
		return GET(event({ ip }));
	},
	'public-pack:ip': async (ip) => {
		const { POST } = await import('../../src/routes/(portal)/documents/pack/+server');
		return POST(event({ ip }));
	},
	'accept:ip': async (ip) => {
		const { actions } =
			await import('../../src/routes/(portal)/access/agreements/[templateId=uuid]/+page.server');
		return actions.default!(
			event({ ip, form: {}, locals: { requester: holder }, params: { templateId: randomUUID() } })
		);
	},
	'verify:ip': async (ip) => {
		const { actions } = await import('../../src/routes/(portal)/access/verify/+page.server');
		return actions.default!(event({ ip, form: { token: 'not-a-token' } }));
	},
	'request:ip': async (ip) => {
		const { actions } = await import('../../src/routes/(portal)/request/+page.server');
		return actions.request!(
			event({
				ip,
				form: { email: 'limit@acme.example', name: 'L', company: 'Acme', everything: 'on' }
			})
		);
	},
	'signin:ip': async (ip) => {
		const { actions } = await import('../../src/routes/(portal)/request/+page.server');
		return actions.resume!(event({ ip, form: { email: 'limit@acme.example' } }));
	},
	'subscribe:ip': async (ip) => {
		const { actions } = await import('../../src/routes/(portal)/subscribe/+page.server');
		return actions.default!(
			event({ ip, form: { email: 'limit@acme.example', topics: ['document'] } })
		);
	},
	'search:ip': async (ip) => {
		const { load } = await import('../../src/routes/(portal)/search/+page.server');
		return load(event({ ip, path: '/de/search?q=policy' }));
	},
	'oauth-authorize:ip': async (ip) => {
		const { GET } = await import('../../src/routes/auth/oauth/authorize/+server');
		return GET(event({ ip, path: '/auth/oauth/authorize' }));
	}
};

async function keyFor(family: string, ip: string): Promise<string> {
	const scope = family.split(' ')[0]!;
	seen.keys.length = 0;
	seen.headers = {};
	const outcome = await FAMILIES[family]!(ip).catch((thrown: unknown) => thrown);
	expect(refused(outcome)).toBe(true);
	const keys = seen.keys.filter((key) => key.startsWith(`${scope}:`));
	expect(keys).toHaveLength(1);
	return keys[0]!;
}

function refused(outcome: unknown): boolean {
	const shape = outcome as { status?: number; failed?: boolean } | null;
	return shape?.status === 429 || shape?.failed === true;
}

const ENDPOINTS = [
	'download:ip',
	'download:ip (acceptance record)',
	'download-all:ip',
	'public-pack:ip',
	'search:ip',
	'oauth-authorize:ip'
];

describe.each(ENDPOINTS)('%s', (family) => {
	it('names the wait left in Retry-After', async () => {
		await keyFor(family, '198.51.100.30');
		expect(seen.headers['retry-after']).toBe('37');
	});
});

describe.each(Object.keys(FAMILIES))('%s', (family) => {
	it('counts two addresses in one IPv6 /64 as one client', async () => {
		const first = await keyFor(family, '2001:db8:7:9::1');
		const second = await keyFor(family, '2001:db8:7:9:ffff:ffff:ffff:fffe');
		expect(second).toBe(first);
		expect(await keyFor(family, '2001:db8:7:a::1')).not.toBe(first);
	});

	it('counts two IPv4 addresses as two clients', async () => {
		const first = await keyFor(family, '198.51.100.20');
		expect(await keyFor(family, '198.51.100.21')).not.toBe(first);
		expect(await keyFor(family, '::ffff:198.51.100.20')).toBe(first);
	});
});
