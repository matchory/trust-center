import { isHttpError } from '@sveltejs/kit';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { applyHandleEnv, fakeEvent, fakeResolve } from '../helpers/hooks';

/**
 * What `handle` does with a staff session cookie, decided by the route the
 * router matched: which console routes each role reaches, where a stale
 * cookie is cleared, and which answers no shared cache may store. The session
 * lookup is stubbed by token, so no database is needed.
 */
vi.mock('../../src/lib/server/auth/session', async (original) => ({
	...(await original<typeof import('../../src/lib/server/auth/session')>()),
	validateStaffSession: vi.fn(async (_db: unknown, token: string) =>
		token === 'admin' || token === 'approver'
			? {
					user: { id: `${token}-id`, email: `${token}@example.com`, name: token, role: token },
					expiresAt: new Date(Date.now() + 60_000)
				}
			: null
	)
}));

// Agents on, so the consent page and `/oauth` reach the session work rather
// than the agent gate's 404.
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
	method = 'GET'
) {
	const event = fakeEvent(pathname, '', routeId);
	const remove = vi.fn();
	return {
		event: {
			...event,
			request: new Request(`${SELF}${pathname}`, {
				method,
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
		if (isHttpError(caught)) return caught.status;
		throw caught;
	}
}

// The owner's approver boundary (red-team F-03): these families are an
// admin's, every route below them and every method.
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
	['/de/admin/tokens', '/(admin)/admin/tokens'],
	['/de/admin/api-clients', '/(admin)/admin/api-clients'],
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

describe('handle: a stale staff cookie', () => {
	// The portal is cookie-free and shared-cacheable: a deletion header there is
	// what a cache that stores such answers would replay to every visitor
	// (red-team F-11).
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
		['/auth/login', '/auth/login'],
		['/oauth/authorize', '/oauth/authorize']
	])('is cleared on %s, where staff sign in', async (path, id) => {
		const handle = await loadHandle();
		const { event, remove } = staffEvent(path, id, 'stale');

		await statusOf(handle({ event, resolve: fakeResolve() }));

		expect(remove).toHaveBeenCalledWith('__Host-tc_staff_session', expect.anything());
	});
});

describe('handle: console answers and shared caches', () => {
	// A console page carries requester names and addresses; with no directive a
	// shared cache may keep a 200 by heuristic (red-team F-12).
	it.each([
		['/de/admin/requests', '/(admin)/admin/requests'],
		['/de/admin/grants', '/(admin)/admin/grants'],
		['/de/admin/oauth/consent', '/(admin)/admin/oauth/consent'],
		['/oauth/authorize', '/oauth/authorize'],
		['/auth/login', '/auth/login']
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
