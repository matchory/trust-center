import { describe, expect, it } from 'vitest';
import {
	activeTraceId,
	requestAttributes,
	requestSpanName,
	withSpan
} from '../../src/lib/server/telemetry';
import { expectNoSensitiveAttributes, recordingSpans } from '../helpers/telemetry';

const spans = recordingSpans();

describe('requestAttributes', () => {
	it('carries route, method and status', () => {
		expect(
			requestAttributes({ method: 'GET', routeId: '/(portal)/[locale]', status: 200 })
		).toEqual({
			'http.request.method': 'GET',
			'http.route': '/(portal)/[locale]',
			'http.response.status_code': 200
		});
	});

	it('omits http.route entirely for an unmatched request', () => {
		const attributes = requestAttributes({ method: 'GET', routeId: null, status: 404 });
		expect(attributes).not.toHaveProperty('http.route');
		expect(requestSpanName('GET', null)).toBe('GET unmatched');
	});
});

describe('withSpan', () => {
	it('returns the callback value and ends exactly one span', async () => {
		const result = await withSpan('unit', { 'job.name': 'x' }, async () => 42);

		expect(result).toBe(42);
		const finished = spans();
		expect(finished).toHaveLength(1);
		expect(finished[0]?.name).toBe('unit');
		expect(finished[0]?.attributes['job.name']).toBe('x');
	});

	it('ends the span and marks it an error when the callback throws', async () => {
		await expect(
			withSpan('boom', {}, async () => {
				throw new Error('nope');
			})
		).rejects.toThrow('nope');

		const finished = spans();
		expect(finished).toHaveLength(1);
		expect(finished[0]?.status.code).toBe(2); // SpanStatusCode.ERROR
		expect(finished[0]?.status.message).toBeUndefined();
	});

	// An SMTP bounce can name the recipient, and `purgeRequester` cannot reach an exported span.
	it('carries the failing address nowhere when the callback throws with one in its message', async () => {
		await expect(
			withSpan('mail send', {}, async () => {
				throw new Error('550 no such user <person@acme.example> token=SECRET from 10.0.0.4');
			})
		).rejects.toThrow();

		const finished = spans();
		expect(finished).toHaveLength(1);
		expectNoSensitiveAttributes(finished[0]);
	});

	it('exposes the active trace id inside the span and nothing outside it', async () => {
		const inside = await withSpan('outer', {}, async () => activeTraceId());

		expect(inside).toMatch(/^[0-9a-f]{32}$/);
		expect(activeTraceId()).toBeUndefined();
	});
});
