import { beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../src/hooks.server';
import { applyHandleEnv, fakeEvent, fakeResolve } from '../helpers/hooks';

beforeAll(applyHandleEnv);

const SELF = 'https://trust.example.com';

function formPost(pathname: string, routeId: string | null, headers: Record<string, string> = {}) {
	const event = fakeEvent(pathname, '', routeId);
	return {
		...event,
		request: new Request(`${SELF}${pathname}`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
			body: 'a=b'
		})
	} as typeof event;
}

describe('handle: cross-site form submissions', () => {
	it('lets a form from the app itself through to the route', async () => {
		const resolve = fakeResolve();

		await handle({
			event: formPost('/de/request', '/(portal)/request', { origin: SELF }),
			resolve
		});

		expect(resolve).toHaveBeenCalledOnce();
	});

	it.each([
		['a foreign Origin', { origin: 'https://evil.example' }],
		['no Origin', {}]
	])('answers 403 to a form with %s, before the route runs', async (_name, headers) => {
		const resolve = fakeResolve();

		const response = await handle({
			event: formPost('/de/request', '/(portal)/request', headers),
			resolve
		});

		expect(response.status).toBe(403);
		expect(await response.text()).toBe('Cross-site POST form submissions are forbidden');
		expect(resolve).not.toHaveBeenCalled();
	});

	it('answers in JSON to a caller that asked for it', async () => {
		const response = await handle({
			event: formPost('/de/request', '/(portal)/request', {
				accept: 'application/json'
			}),
			resolve: fakeResolve()
		});

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			message: 'Cross-site POST form submissions are forbidden'
		});
	});

	it('refuses ahead of the agent gate', async () => {
		const response = await handle({
			event: formPost('/admin/oauth/consent', '/(admin)/admin/oauth/consent'),
			resolve: fakeResolve()
		});

		expect(response.status).toBe(403);
	});

	it('lets a form with no Origin through to the token endpoint, where the agent gate answers', async () => {
		const path = '/auth/oauth/token';
		const response = await handle({ event: formPost(path, path), resolve: fakeResolve() });

		expect(response.status).toBe(404);
	});

	it('lets a form with no Origin through to the revocation endpoint', async () => {
		const path = '/auth/oauth/revoke';
		const resolve = fakeResolve();
		await handle({ event: formPost(path, path), resolve });

		expect(resolve).toHaveBeenCalledOnce();
	});

	it('goes by the matched route, not the path as written', async () => {
		const response = await handle({
			event: formPost('/auth/oauth/token', '/(portal)/request'),
			resolve: fakeResolve()
		});

		expect(response.status).toBe(403);
	});
});
