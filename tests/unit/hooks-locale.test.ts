import { beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../src/hooks.server';
import { reroute } from '../../src/hooks';
import { applyHandleEnv, fakeEvent, fakeResolve } from '../helpers/hooks';

beforeAll(applyHandleEnv);

describe('handle: locale routing', () => {
	it('rejects a compiled-but-disabled locale with a 404, before resolve is called', async () => {
		const resolve = fakeResolve();

		// Answered rather than thrown, so that it can say `no-store`: a thrown
		// error leaves `handle` without the directives it adds after `resolve`.
		const response = await handle({ event: fakeEvent('/en/documents'), resolve });
		expect(response.status).toBe(404);
		expect(response.headers.get('cache-control')).toBe('no-store');

		expect(resolve).not.toHaveBeenCalled();
	});

	it('allows a compiled and enabled locale through', async () => {
		const resolve = fakeResolve();
		const event = fakeEvent('/de/documents');

		await handle({ event, resolve });

		expect(resolve).toHaveBeenCalledOnce();
		expect(event.locals.pathLocale).toBe('de');
		expect(event.locals.locale).toBe('de');
	});

	it('allows the unprefixed root through, leaving pathLocale null for the layout redirect', async () => {
		const resolve = fakeResolve();
		const event = fakeEvent('/');

		await handle({ event, resolve });

		expect(resolve).toHaveBeenCalledOnce();
		expect(event.locals.pathLocale).toBeNull();
	});

	it('marks the negotiated redirect as varying by Accept-Language', async () => {
		const response = await handle({ event: fakeEvent('/'), resolve: fakeResolve(302) });

		expect(response.headers.get('vary')).toMatch(/accept-language/i);
	});

	// The header belongs on the negotiation, not on every path that happens to
	// carry no locale prefix: a `Vary` on a publicly cacheable document
	// fragments a shared cache along a dimension that cannot change the body.
	it.each([
		'/sitemap.xml',
		'/robots.txt',
		'/branding.css',
		'/.well-known/security.txt',
		'/api/v1/activity'
	])('leaves %s free of an Accept-Language Vary', async (pathname) => {
		const response = await handle({ event: fakeEvent(pathname), resolve: fakeResolve() });

		expect(response.headers.get('vary')).toBeNull();
	});

	// RFC 9116 fixes the location, so the path can never gain a locale prefix:
	// it is classified as unprefixed and rerouted to itself. That it is not
	// redirected is the root layout load's doing, and a `+server.ts` has none.
	it('passes /.well-known/security.txt through with no locale', async () => {
		const resolve = fakeResolve();
		const event = fakeEvent('/.well-known/security.txt');

		await handle({ event, resolve });

		expect(resolve).toHaveBeenCalledOnce();
		expect(event.locals.pathLocale).toBeNull();
		expect(reroute({ url: event.url, fetch })).toBe('/.well-known/security.txt');
	});
});
