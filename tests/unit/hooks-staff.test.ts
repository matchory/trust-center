import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyHandleEnv, fakeEvent, fakeResolve } from '../helpers/hooks';

vi.mock('../../src/lib/server/auth/session', async (original) => ({
	...(await original<typeof import('../../src/lib/server/auth/session')>()),
	validateStaffSession: vi.fn(async (_db: unknown, token: string) =>
		['admin', 'approver', 'contributor'].includes(token)
			? {
					user: { id: `${token}-id`, email: `${token}@example.com`, name: token, role: token },
					expiresAt: new Date(Date.now() + 60_000)
				}
			: null
	)
}));

// Agents on, so these routes are not the agent gate's 404.
beforeAll(() => {
	applyHandleEnv();
	process.env.MCP_ENABLED = 'true';
});

const SELF = 'https://trust.example.com';

async function loadHandle() {
	return (await import('../../src/hooks.server')).handle;
}

function staffEvent(
	pathname: string,
	routeId: string | null,
	token: string | undefined,
	method = 'GET',
	{ search = '', headers = {} }: { search?: string; headers?: Record<string, string> } = {}
) {
	const event = fakeEvent(pathname, search, routeId);
	const remove = vi.fn();
	return {
		event: {
			...event,
			request: new Request(`${SELF}${pathname}${search}`, {
				method,
				headers,
				...(method === 'POST'
					? {
							headers: { 'content-type': 'application/x-www-form-urlencoded', origin: SELF },
							body: 'a=b'
						}
					: {})
			}),
			cookies: {
				get: (name: string) => (name === '__Host-tc_staff_session' ? token : undefined),
				delete: remove
			}
		} as unknown as typeof event,
		remove
	};
}

async function statusOf(run: Response | Promise<Response>): Promise<number> {
	try {
		return (await run).status;
	} catch (caught) {
		if (isHttpError(caught) || isRedirect(caught)) return caught.status;
		throw caught;
	}
}

const ADMIN_ONLY: [string, string][] = [
	['/de/admin/requesters', '/(admin)/admin/requesters'],
	['/de/admin/requesters/x', '/(admin)/admin/requesters/[id=uuid]'],
	['/de/admin/settings/branding', '/(admin)/admin/settings/branding'],
	['/de/admin/settings/access', '/(admin)/admin/settings/access'],
	['/de/admin/settings/integrations', '/(admin)/admin/settings/integrations'],
	['/de/admin/rules', '/(admin)/admin/rules'],
	['/de/admin/rules/new', '/(admin)/admin/rules/new'],
	['/de/admin/rules/x', '/(admin)/admin/rules/[id=uuid]'],
	['/de/admin/groups', '/(admin)/admin/groups'],
	['/de/admin/groups/x', '/(admin)/admin/groups/[id=uuid]'],
	['/de/admin/agreements', '/(admin)/admin/agreements'],
	['/de/admin/agreements/new', '/(admin)/admin/agreements/new'],
	[
		'/de/admin/agreements/x/versions/y',
		'/(admin)/admin/agreements/[id=uuid]/versions/[versionId=uuid]'
	],
	['/de/admin/labels', '/(admin)/admin/labels'],
	['/de/admin/facts', '/(admin)/admin/facts'],
	['/de/admin/api-clients', '/(admin)/admin/api-clients'],
	['/de/admin/settings/sign-in', '/(admin)/admin/settings/sign-in'],
	['/de/admin/_states', '/(admin)/admin/_states'],
	['/de/admin/audit', '/(admin)/admin/audit'],
	['/de/admin/audit/export', '/(admin)/admin/audit/export'],
	['/de/admin/companies/acme.example/report', '/(admin)/admin/companies/[domain]/report']
];

describe('handle: the approver boundary', () => {
	it.each(
		ADMIN_ONLY.flatMap(([path, id]) => [
			[path, id, 'GET'],
			[path, id, 'POST']
		])
	)(
		'refuses an approver %s (%s) on %s with 403, before the route runs',
		async (path, id, method) => {
			const handle = await loadHandle();
			const resolve = fakeResolve();

			const status = await statusOf(
				handle({ event: staffEvent(path, id, 'approver', method).event, resolve })
			);

			expect(status).toBe(403);
			expect(resolve).not.toHaveBeenCalled();
		}
	);

	it.each(ADMIN_ONLY)('lets an admin reach %s', async (path, id) => {
		const handle = await loadHandle();
		const resolve = fakeResolve();

		await handle({ event: staffEvent(path, id, 'admin').event, resolve });

		expect(resolve).toHaveBeenCalledOnce();
	});

	it.each([
		['/de/admin', '/(admin)/admin'],
		['/de/admin/requests', '/(admin)/admin/requests'],
		['/de/admin/grants', '/(admin)/admin/grants'],
		['/de/admin/companies/acme.example', '/(admin)/admin/companies/[domain]'],
		['/de/admin/documents', '/(admin)/admin/documents'],
		['/de/admin/agents', '/(admin)/admin/agents'],
		['/de/admin/theme', '/(admin)/admin/theme']
	])('lets an approver reach %s', async (path, id) => {
		const handle = await loadHandle();
		const resolve = fakeResolve();

		await handle({ event: staffEvent(path, id, 'approver').event, resolve });

		expect(resolve).toHaveBeenCalledOnce();
	});
});

const REQUESTS = '/(admin)/admin/requests';

describe('handle: the console without a session', () => {
	it.each([
		['/de/admin', '', '/(admin)/admin', 'GET', '/de/admin'],
		['/de/admin/requests', '?q=a&page=2', REQUESTS, 'GET', '/de/admin/requests?q=a&page=2'],
		['/de/admin/requests', '', REQUESTS, 'HEAD', '/de/admin/requests'],
		['/admin/requests', '?q=a', REQUESTS, 'GET', '/de/admin/requests?q=a'],
		['/de/admin/agents', '', '/(admin)/admin/agents', 'GET', '/de/admin/agents']
	])(
		'sends %s%s (%s, %s) to sign in and back to %s, before a load runs',
		async (path, search, id, method, returnTo) => {
			const handle = await loadHandle();
			const resolve = fakeResolve();
			const { event } = staffEvent(path, id, undefined, method, { search });

			await expect((async () => handle({ event, resolve }))()).rejects.toMatchObject({
				status: 303,
				location: `/auth/sso/login?returnTo=${encodeURIComponent(returnTo)}`
			});
			expect(resolve).not.toHaveBeenCalled();
		}
	);

	it.each(
		[
			['/de/admin/requests/export', '/(admin)/admin/requests/export'],
			['/de/admin/audit/export', '/(admin)/admin/audit/export'],
			['/de/admin/insights/export/requests', '/(admin)/admin/insights/export/[metric]'],
			['/de/admin/companies/acme.example/report', '/(admin)/admin/companies/[domain]/report'],
			[
				'/de/admin/documents/x/files/y/thumbnail',
				'/(admin)/admin/documents/[id=uuid]/files/[fileId=uuid]/thumbnail'
			]
		].flatMap(([path, id]) => [
			[path!, id!, 'GET'],
			[path!, id!, 'HEAD']
		])
	)('refuses the endpoint %s (%s, %s) without a redirect', async (path, id, method) => {
		const handle = await loadHandle();
		const resolve = fakeResolve();
		const { event } = staffEvent(path!, id!, undefined, method, {
			headers: { accept: 'text/html' }
		});

		const response = await handle({ event, resolve });

		expect(response.status).toBe(403);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(resolve).not.toHaveBeenCalled();
	});

	it('answers a data request with the redirect as JSON', async () => {
		const handle = await loadHandle();
		const resolve = fakeResolve();
		const { event } = staffEvent('/de/admin/requests', REQUESTS, undefined);
		Object.assign(event, { isDataRequest: true });

		const response = await handle({ event, resolve });

		expect(await response.json()).toEqual({
			type: 'redirect',
			location: '/auth/sso/login?returnTo=%2Fde%2Fadmin%2Frequests'
		});
		expect(resolve).not.toHaveBeenCalled();
	});

	it('leaves an address no route matches to the 404 page', async () => {
		const handle = await loadHandle();
		const resolve = fakeResolve(404);

		await handle({ event: staffEvent('/de/admin/nowhere', null, undefined).event, resolve });

		expect(resolve).toHaveBeenCalledOnce();
	});
});

describe('handle: a console route nobody gave a role', () => {
	const PATH = '/de/admin/rules/added-later';
	const ID = '/(admin)/admin/rules/added-later';

	afterEach(() => vi.restoreAllMocks());

	it.each(
		['admin', 'approver', 'contributor'].flatMap((role) => [
			[role, 'GET'],
			[role, 'HEAD'],
			[role, 'POST']
		])
	)('is refused to %s on %s, and logged by its route', async (role, method) => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const handle = await loadHandle();
		const resolve = fakeResolve();
		const { event } = staffEvent(PATH, ID, role, method, {
			search: '?q=private',
			headers: { accept: 'text/html' }
		});

		const response = await handle({ event, resolve });

		expect(response.status).toBe(403);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(resolve).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledOnce();
		expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({
			level: 'error',
			scope: 'console',
			route: ID
		});
		expect(log.mock.calls[0]![0]).not.toContain('private');
	});

	it('is refused without a session too, with no way in through sign-in', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const handle = await loadHandle();
		const resolve = fakeResolve();

		const response = await handle({ event: staffEvent(PATH, ID, undefined).event, resolve });

		expect(response.status).toBe(403);
		expect(resolve).not.toHaveBeenCalled();
	});
});

describe('handle: the contributor boundary', () => {
	it.each([
		['/de/admin/requests', REQUESTS, 'GET'],
		['/de/admin/requests', REQUESTS, 'POST'],
		['/de/admin/requests/export', '/(admin)/admin/requests/export', 'GET'],
		['/de/admin/rules', '/(admin)/admin/rules', 'GET'],
		['/de/admin', '/(admin)/admin', 'POST']
	])('refuses %s (%s) on %s', async (path, id, method) => {
		const handle = await loadHandle();
		const resolve = fakeResolve();

		expect(
			await statusOf(handle({ event: staffEvent(path, id, 'contributor', method).event, resolve }))
		).toBe(403);
		expect(resolve).not.toHaveBeenCalled();
	});

	it.each(['GET', 'HEAD'])('leads from the overview to the library on %s', async (method) => {
		const handle = await loadHandle();
		const { event } = staffEvent('/de/admin', '/(admin)/admin', 'contributor', method);

		await expect((async () => handle({ event, resolve: fakeResolve() }))()).rejects.toMatchObject({
			status: 303,
			location: '/de/admin/library'
		});
	});

	it.each([
		['/de/admin/library', '/(admin)/admin/library'],
		['/de/admin/agents', '/(admin)/admin/agents'],
		['/de/admin/refused', '/(admin)/admin/refused']
	])('lets a contributor reach %s', async (path, id) => {
		const handle = await loadHandle();
		const resolve = fakeResolve();

		await handle({ event: staffEvent(path, id, 'contributor').event, resolve });

		expect(resolve).toHaveBeenCalledOnce();
	});

	it('names the refused endpoint on the refusal page', async () => {
		const handle = await loadHandle();
		const { event } = staffEvent(
			'/de/admin/companies/acme.example/report',
			'/(admin)/admin/companies/[domain]/report',
			'approver',
			'GET',
			{ headers: { accept: 'text/html' } }
		);

		await expect((async () => handle({ event, resolve: fakeResolve() }))()).rejects.toMatchObject({
			status: 303,
			location: '/de/admin/refused?from=companies/report'
		});
	});
});

describe('handle: a stale staff cookie', () => {
	it.each([
		['/de', '/(portal)'],
		['/de/documents', '/(portal)/documents'],
		['/sitemap.xml', '/sitemap.xml'],
		['/branding.css', '/branding.css'],
		['/api/documents/x', '/api/documents/[fileId=uuid]'],
		['/nowhere', null]
	])('is left alone on %s', async (path, id) => {
		const handle = await loadHandle();
		const { event, remove } = staffEvent(path, id, 'stale');

		await handle({ event, resolve: fakeResolve() });

		expect(remove).not.toHaveBeenCalled();
		expect(event.locals.staff).toBeNull();
	});

	it.each([
		['/de/admin/requests', '/(admin)/admin/requests'],
		['/auth/sso/login', '/auth/sso/login'],
		['/auth/oauth/authorize', '/auth/oauth/authorize']
	])('is cleared on %s, where staff sign in', async (path, id) => {
		const handle = await loadHandle();
		const { event, remove } = staffEvent(path, id, 'stale');

		await statusOf(handle({ event, resolve: fakeResolve() }));

		expect(remove).toHaveBeenCalledWith('__Host-tc_staff_session', expect.anything());
	});
});

describe('handle: console answers and shared caches', () => {
	it.each([
		['/de/admin/requests', '/(admin)/admin/requests'],
		['/de/admin/grants', '/(admin)/admin/grants'],
		['/de/admin/oauth/consent', '/(admin)/admin/oauth/consent'],
		['/auth/oauth/authorize', '/auth/oauth/authorize'],
		['/auth/sso/login', '/auth/sso/login']
	])('marks %s private and no-store', async (path, id) => {
		const handle = await loadHandle();

		const response = await handle({
			event: staffEvent(path, id, 'admin').event,
			resolve: fakeResolve()
		});

		expect(response.headers.get('cache-control')).toBe('private, no-store');
	});

	it('keeps a directive the route set itself', async () => {
		const handle = await loadHandle();
		const resolve = vi.fn(
			async () => new Response(null, { headers: { 'cache-control': 'no-store, max-age=0' } })
		);

		const response = await handle({
			event: staffEvent('/de/admin/audit/export', '/(admin)/admin/audit/export', 'admin').event,
			resolve
		});

		expect(response.headers.get('cache-control')).toBe('no-store, max-age=0');
	});

	it('leaves a portal page to its own directive', async () => {
		const handle = await loadHandle();

		const response = await handle({
			event: staffEvent('/de', '/(portal)', undefined).event,
			resolve: fakeResolve()
		});

		expect(response.headers.has('cache-control')).toBe(false);
	});
});

describe('handle: the Agents page while agents are off', () => {
	it.each([
		['a signed-in person’s read to the page', 'admin', 'GET', true],
		['a signed-in person’s write to the gate', 'admin', 'POST', false],
		['a visitor’s read to the gate', undefined, 'GET', false]
	])('leaves %s', async (_, token, method, reachesPage) => {
		vi.resetModules();
		applyHandleEnv();
		vi.stubEnv('MCP_ENABLED', 'false');
		vi.stubEnv('API_ENABLED', 'false');
		const handle = await loadHandle();
		const resolve = fakeResolve();
		const { event } = staffEvent('/de/admin/agents', '/(admin)/admin/agents', token, method);

		const response = await handle({ event, resolve });

		expect(resolve).toHaveBeenCalledTimes(reachesPage ? 1 : 0);
		expect(response.status).toBe(reachesPage ? 200 : 404);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.resetModules();
	});
});
