import { SpanKind } from '@opentelemetry/api';
import { beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../src/hooks.server';
import { applyHandleEnv, fakeEvent, fakeResolve } from '../helpers/hooks';
import {
	expectNoSensitiveAttributes,
	recordingMetrics,
	recordingSpans
} from '../helpers/telemetry';

beforeAll(applyHandleEnv);

const spans = recordingSpans();
const metrics = recordingMetrics();

describe('the request span', () => {
	it('names the span for the route and carries route, method and status', async () => {
		const resolve = fakeResolve();

		await handle({
			event: fakeEvent('/de/documents', '', '/(portal)/[locale]/documents'),
			resolve
		});

		const finished = spans();
		expect(finished).toHaveLength(1);
		expect(finished[0]?.name).toBe('GET /(portal)/[locale]/documents');
		expect(finished[0]?.attributes['http.route']).toBe('/(portal)/[locale]/documents');
		expect(finished[0]?.attributes['http.response.status_code']).toBe(200);
	});

	it('is a SERVER span, not the SDK default', async () => {
		await handle({ event: fakeEvent('/de', '', '/(portal)/[locale]'), resolve: fakeResolve() });

		expect(spans()[0]?.kind).toBe(SpanKind.SERVER);
	});
});

describe('no span attribute carries a secret or an identity', () => {
	// Tokens live in query strings, and a monitoring platform is out of `purgeRequester`'s reach.
	it('records nothing from the query string of a verification link', async () => {
		await handle({
			event: fakeEvent(
				'/de/access/verify',
				'?token=SUPERSECRETTOKENVALUE&email=person%40acme.example',
				'/(portal)/access/verify'
			),
			resolve: fakeResolve()
		});

		const finished = spans();
		expect(finished).toHaveLength(1);
		expectNoSensitiveAttributes(finished[0], 'SUPERSECRETTOKENVALUE');
	});
});

describe('a request that throws before resolve', () => {
	it('still emits a span and a duration data point, carrying the thrown status', async () => {
		const resolve = fakeResolve();
		const event = fakeEvent('/de/admin/controls', '', '/(admin)/admin/controls');
		Object.assign(event, {
			request: new Request('https://trust.example.com/de/admin/controls', {
				method: 'POST',
				headers: { origin: 'https://trust.example.com' }
			})
		});

		await expect(handle({ event, resolve })).rejects.toMatchObject({ status: 303 });

		expect(resolve).not.toHaveBeenCalled();

		const finished = spans();
		expect(finished).toHaveLength(1);
		expect(finished[0]?.attributes['http.request.method']).toBe('POST');
		expect(finished[0]?.attributes['http.response.status_code']).toBe(303);

		const points = await metrics.points('http.server.request.duration');
		expect(points).toHaveLength(1);
		expect(points[0]?.attributes['http.response.status_code']).toBe(303);
	});
});
