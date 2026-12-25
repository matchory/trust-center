import { expect, test } from './fixtures';
import {
	CONSOLE_ENDPOINTS,
	CONSOLE_ROUTES,
	roleReaches
} from '../../src/lib/server/auth/console-routes';
import { signInAsApprover } from '../helpers/admin';
import { adminRouteIds } from '../helpers/admin-routes';

const routes = adminRouteIds();
const pages = routes.filter(({ routeId }) => !CONSOLE_ENDPOINTS.has(routeId));
const endpoints = routes.filter(({ routeId }) => CONSOLE_ENDPOINTS.has(routeId));

const signIn = (path: string) => `/auth/sso/login?returnTo=${encodeURIComponent(path)}`;

test('signed out, every console page leads to sign-in and back', async ({ request }) => {
	expect(pages.length).toBeGreaterThan(50);
	for (const method of ['GET', 'HEAD']) {
		for (const { path } of pages) {
			const response = await request.fetch(`${path}?q=a`, { method, maxRedirects: 0 });
			expect.soft(response.status(), `${method} ${path}`).toBe(303);
			expect.soft(response.headers()['location'], `${method} ${path}`).toBe(signIn(`${path}?q=a`));
		}
	}
});

test('signed out, every console endpoint is refused without a redirect', async ({ request }) => {
	expect(endpoints.map(({ routeId }) => routeId).sort()).toEqual([...CONSOLE_ENDPOINTS].sort());
	for (const method of ['GET', 'HEAD']) {
		for (const { path } of endpoints) {
			const response = await request.fetch(path, {
				method,
				headers: { accept: 'text/html' },
				maxRedirects: 0
			});
			expect.soft(response.status(), `${method} ${path}`).toBe(403);
			expect.soft(response.headers()['cache-control'], `${method} ${path}`).toBe('no-store');
		}
	}
});

test('signed out, a percent-escaped path is treated as the route it reaches', async ({
	request
}) => {
	const page = await request.get('/en/admin/%72equests', { maxRedirects: 0 });
	expect(page.status()).toBe(303);
	expect(page.headers()['location']).toBe(signIn('/en/admin/%72equests'));

	const endpoint = await request.get('/en/admin/requests/%65xport', { maxRedirects: 0 });
	expect(endpoint.status()).toBe(403);
});

test('signed out, an address without a language returns to the one negotiated', async ({
	request
}) => {
	const response = await request.get('/admin/requests?q=a', {
		headers: { 'accept-language': 'en' },
		maxRedirects: 0
	});
	expect(response.status()).toBe(303);
	expect(response.headers()['location']).toBe(signIn('/en/admin/requests?q=a'));
});

test('signed out, page data answers with the sign-in and nothing else', async ({ request }) => {
	const response = await request.get('/en/admin/requests/__data.json', { maxRedirects: 0 });
	expect(response.status()).toBe(200);
	expect(await response.json()).toEqual({
		type: 'redirect',
		location: signIn('/en/admin/requests')
	});
});

test('signed out, an address no route matches is a 404', async ({ request }) => {
	const response = await request.get('/en/admin/no-such-section', { maxRedirects: 0 });
	expect(response.status()).toBe(404);
});

test('an approver reaches no route above their role, by GET or by POST', async ({ page }) => {
	await signInAsApprover(page);
	const origin = new URL(page.url()).origin;
	const above = routes.filter(({ routeId }) => !roleReaches('approver', routeId));
	expect(above.length).toBe(
		Object.values(CONSOLE_ROUTES).filter((role) => role === 'admin').length
	);

	for (const { path } of above) {
		const read = await page.request.get(path, { maxRedirects: 0 });
		expect.soft(read.status(), `GET ${path}`).toBe(403);
		const write = await page.request.post(path, {
			form: {},
			headers: { origin },
			maxRedirects: 0
		});
		expect.soft(write.status(), `POST ${path}`).toBe(403);
	}

	const escaped = await page.request.get('/en/admin/%61udit/export', { maxRedirects: 0 });
	expect(escaped.status()).toBe(403);
	const open = await page.request.get('/en/admin/insights/export/requests');
	expect(open.status()).toBe(200);
});
