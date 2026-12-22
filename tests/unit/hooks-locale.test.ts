import { isHttpError } from '@sveltejs/kit';
import { beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../src/hooks.server';
import { reroute } from '../../src/hooks';
import { applyHandleEnv, fakeEvent, fakeResolve } from '../helpers/hooks';

beforeAll(applyHandleEnv);

describe('handle: locale routing', () => {
	it('rejects a compiled-but-disabled locale with a 404, before resolve is called', async () => {
		const resolve = fakeResolve();

		try {
			await handle({ event: fakeEvent('/en/documents'), resolve });
			expect.fail('expected handle to throw');
		} catch (caught) {
			if (!isHttpError(caught)) throw caught;
			expect(caught.status).toBe(404);
		}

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

	// A needless `Vary` would fragment a shared cache for a body that cannot change.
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

	it('passes /.well-known/security.txt through with no locale', async () => {
		const resolve = fakeResolve();
		const event = fakeEvent('/.well-known/security.txt');

		await handle({ event, resolve });

		expect(resolve).toHaveBeenCalledOnce();
		expect(event.locals.pathLocale).toBeNull();
		expect(reroute({ url: event.url, fetch })).toBe('/.well-known/security.txt');
	});
});
