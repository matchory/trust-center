import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeTraceId, withSpan } from '../../src/lib/server/telemetry';

/**
 * No tracer provider, but a context manager: without one, the check for no active span would hide
 * the check for an all-zero trace id.
 */
beforeAll(() => {
	trace.disable();
	context.disable();
	context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
});

afterAll(() => {
	context.disable();
});

describe('activeTraceId with no provider registered', () => {
	it('returns undefined for an active span carrying the all-zero trace id', async () => {
		const { reported, raw } = await withSpan('probe', {}, async () => ({
			reported: activeTraceId(),
			raw: trace.getActiveSpan()?.spanContext().traceId
		}));

		// A span is active, so this is not the missing-span guard: the no-op tracer hands out this id.
		expect(raw).toBe('00000000000000000000000000000000');

		expect(reported).toBeUndefined();
	});

	it('is undefined outside a span too, which is the other guard', async () => {
		expect(activeTraceId()).toBeUndefined();
	});
});
