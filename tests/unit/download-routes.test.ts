import { isRedirect } from '@sveltejs/kit';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyHandleEnv } from '../helpers/hooks';

/**
 * A download that did not happen is never recorded (red-team F-15). HEAD
 * transfers no body, and the framework answers it with a route's GET when the
 * route names no HEAD, so each download route names one that does nothing; and
 * "Download all" is not built for a navigation another site started. Each
 * answer here arrives before any database work, so none is needed.
 */
beforeAll(applyHandleEnv);

const routes = {
	public: () => import('../../src/routes/api/documents/[fileId=uuid]/+server'),
	gated: () => import('../../src/routes/(portal)/access/documents/[fileId=uuid]/+server'),
	all: () => import('../../src/routes/(portal)/access/documents/all/+server')
};

type Handler = (event: never) => Response | Promise<Response>;

function event(path: string, headers: Record<string, string> = {}) {
	const url = new URL(`https://trust.example.com${path}`);
	return {
		url,
		request: new Request(url, { headers }),
		params: { fileId: '00000000-0000-4000-8000-000000000000' },
		locals: { locale: 'en', requester: { id: 'r' } },
		getClientAddress: () => '192.0.2.1'
	} as never;
}

describe('HEAD on a download route', () => {
	it.each(Object.keys(routes) as (keyof typeof routes)[])(
		'is refused on the %s route, and names GET',
		async (name) => {
			const module = (await routes[name]()) as { HEAD?: Handler };
			expect(module.HEAD, `${name} names a HEAD`).toBeTypeOf('function');

			const response = await module.HEAD!(event('/en/access/documents/x'));

			expect(response.status).toBe(405);
			expect(response.headers.get('allow')).toBe('GET');
		}
	);
});

describe('"Download all" asked for by another site', () => {
	it.each(['cross-site', 'same-site'])(
		'sends a %s navigation to the access page, building nothing',
		async (site) => {
			const { GET } = (await routes.all()) as unknown as { GET: Handler };

			let thrown: unknown;
			try {
				await GET(event('/en/access/documents/all', { 'sec-fetch-site': site }));
			} catch (caught) {
				thrown = caught;
			}

			expect(isRedirect(thrown)).toBe(true);
			expect(thrown).toMatchObject({ status: 303, location: '/en/access' });
		}
	);
});
