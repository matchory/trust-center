import type { Handle } from '@sveltejs/kit/hooks';
import { vi } from 'vitest';

type Event = Parameters<Handle>[0]['event'];

/**
 * `getConfig()` memoises, so this must run before the first `handle()`. `LOCALES` is a strict
 * subset of the compiled locales, which makes the "compiled but not enabled" 404 reachable.
 */
export function applyHandleEnv(): void {
	Object.assign(process.env, {
		DATABASE_URL: 'postgres://tc:tc@localhost:5432/tc',
		BASE_URL: 'https://trust.example.com',
		LOCALES: 'de',
		DEFAULT_LOCALE: 'de',
		OIDC_ISSUER: 'https://idp.example.com',
		OIDC_CLIENT_ID: 'trust-center',
		OIDC_CLIENT_SECRET: 'secret',
		OIDC_ADMIN_GROUP: 'trust-center-admins'
	});
}

export function fakeEvent(pathname: string, search = '', routeId: string | null = null): Event {
	return {
		url: new URL(`https://trust.example.com${pathname}${search}`),
		request: new Request(`https://trust.example.com${pathname}${search}`),
		cookies: { get: () => undefined },
		locals: {} as App.Locals,
		route: { id: routeId }
	} as unknown as Event;
}

export function fakeResolve(status = 200) {
	return vi.fn(async () => new Response(null, { status, headers: new Headers() }));
}
