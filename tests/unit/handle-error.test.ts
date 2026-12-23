import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleError } from '../../src/hooks.server';
import { fakeEvent } from '../helpers/hooks';

afterEach(() => vi.restoreAllMocks());

function logged(spy: ReturnType<typeof vi.spyOn>): Record<string, unknown> {
	expect(spy).toHaveBeenCalledOnce();
	return JSON.parse(String(spy.mock.calls[0]![0])) as Record<string, unknown>;
}

describe('handleError', () => {
	// A chosen answer, not a fault: returning a body here would replace the one the call site wrote.
	it('leaves an app error alone: no log line, no replacement body', async () => {
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

		const result = await handleError({
			kind: 'app',
			error: { status: 429, message: 'Too many searches', code: 'search-throttled' },
			event: fakeEvent('/de/search')
		});

		expect(result).toBeUndefined();
		expect(spy).not.toHaveBeenCalled();
	});

	it('logs an unknown error as a 500 by name and code, and answers with an id', async () => {
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

		const result = await handleError({
			kind: 'unknown',
			error: Object.assign(new TypeError('connection refused at 10.0.0.5'), {
				code: 'ECONNREFUSED'
			}),
			event: fakeEvent('/de/documents', '', '/(portal)/documents')
		});

		const line = logged(spy);
		expect(line).toMatchObject({
			level: 'error',
			status: 500,
			route: '/(portal)/documents',
			name: 'TypeError',
			code: 'ECONNREFUSED'
		});
		expect(JSON.stringify(line)).not.toContain('10.0.0.5');
		expect(result).toEqual({ id: line.id });
	});

	it('logs a framework 4xx, such as an unmatched route, at info, with its own status', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

		const result = await handleError({
			kind: 'framework',
			error: { status: 404, message: 'Not Found' },
			event: fakeEvent('/de/nowhere')
		});

		// The route id is null for an unmatched path, so the path has to name the request.
		expect(errors).not.toHaveBeenCalled();
		expect(logged(spy)).toMatchObject({
			level: 'info',
			status: 404,
			route: null,
			path: '/de/nowhere',
			message: 'Not Found'
		});
		expect(result).toHaveProperty('id');
	});

	it('keeps a framework 5xx in the error log', async () => {
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

		await handleError({
			kind: 'framework',
			error: { status: 503, message: 'Service Unavailable' },
			event: fakeEvent('/de/documents')
		});

		expect(logged(spy)).toMatchObject({ level: 'error', status: 503 });
	});
});
