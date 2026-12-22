import { isRedirect } from '@sveltejs/kit';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyHandleEnv } from '../helpers/hooks';

const routes = {
	public: () => import('../../src/routes/api/documents/[fileId=uuid]/+server'),
	gated: () => import('../../src/routes/(portal)/access/documents/[fileId=uuid]/+server'),
	all: () => import('../../src/routes/(portal)/access/documents/all/+server'),
	record: () => import('../../src/routes/(portal)/access/records/[acceptanceId=uuid]/+server')
};

type Handler = (event: never) => Response | Promise<Response>;
type Route = { HEAD?: Handler; GET: Handler };

const loaded = {} as Record<keyof typeof routes, Route>;

// Loaded here: on a busy machine the first import alone can outlast a test's five seconds.
beforeAll(async () => {
	applyHandleEnv();
	for (const name of Object.keys(routes) as (keyof typeof routes)[]) {
		loaded[name] = (await routes[name]()) as unknown as Route;
	}
}, 60_000);

function event(path: string, headers: Record<string, string> = {}) {
	const url = new URL(`https://trust.example.com${path}`);
	return {
		url,
		request: new Request(url, { headers }),
		params: {
			fileId: '00000000-0000-4000-8000-000000000000',
			acceptanceId: '00000000-0000-4000-8000-000000000000'
		},
		locals: { locale: 'en', requester: { id: 'r' } },
		getClientAddress: () => '192.0.2.1'
	} as never;
}

describe('HEAD on a download route', () => {
	it.each(Object.keys(routes) as (keyof typeof routes)[])(
		'is refused on the %s route, and names GET',
		async (name) => {
			const module = loaded[name];
			expect(module.HEAD, `${name} names a HEAD`).toBeTypeOf('function');

			const response = await module.HEAD!(event('/en/access/documents/x'));

			expect(response.status).toBe(405);
			expect(response.headers.get('allow')).toBe('GET');
		}
	);
});

describe('a gated download asked for by another site', () => {
	it.each(
		(['gated', 'all', 'record'] as const).flatMap((name) =>
			['cross-site', 'same-site'].map((site) => [name, site] as const)
		)
	)('sends a %s request from a %s navigation to the access page', async (name, site) => {
		let thrown: unknown;
		try {
			await loaded[name].GET(event('/en/access/documents/x', { 'sec-fetch-site': site }));
		} catch (caught) {
			thrown = caught;
		}

		expect(isRedirect(thrown)).toBe(true);
		expect(thrown).toMatchObject({ status: 303, location: '/en/access' });
	});
});
