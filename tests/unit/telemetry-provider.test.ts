import { context, metrics, trace } from '@opentelemetry/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shutdownTelemetry, startTelemetry } from '../../src/lib/server/telemetry/provider';

const off = { endpoint: undefined, serviceName: 'trust-center', headers: {}, sampleRatio: 1 };

// Port 9 is the discard port. It is never dialled, since no test here ends a span.
const on = {
	endpoint: 'http://127.0.0.1:9',
	serviceName: 'trust-center',
	headers: {},
	sampleRatio: 1
};

// `@opentelemetry/api` registers globally, and another file in the same worker may have registered
// a provider.
beforeAll(() => {
	trace.disable();
	metrics.disable();
	context.disable();
});

// Left in place, the provider would make other files' spans recording ones.
afterAll(() => {
	trace.disable();
	metrics.disable();
	context.disable();
});

describe('startTelemetry', () => {
	it('registers nothing when no endpoint is configured', async () => {
		await startTelemetry(off);

		// The API's no-op provider has no public marker, so this asserts that a new span does not
		// record.
		const span = trace.getTracer('probe').startSpan('probe');
		expect(span.isRecording()).toBe(false);
		span.end();

		await shutdownTelemetry();
	});

	// Shutdown does a final collect, whose gauge callbacks cold-import the data layer: measured at 4
	// to 11 s in a full run, past the 5 s default.
	it('is idempotent, so a second call does not stack providers', { timeout: 30_000 }, async () => {
		await expect(startTelemetry(on)).resolves.toBe(true);

		// Never ended: only an ended span is queued, and shutdown would then try to export it.
		const first = trace.getTracer('probe').startSpan('probe');
		expect(first.isRecording()).toBe(true);

		// SDK 3 has no `register()` to install a context manager. Without one the span is never active.
		trace.getTracer('probe').startActiveSpan('parent', (parent) => {
			expect(trace.getActiveSpan()).toBe(parent);
		});

		// The return value is the only proof: `registerGlobal` silently refuses a second registration,
		// so nothing else shows a stacked provider.
		await expect(startTelemetry(on)).resolves.toBe(false);

		await expect(shutdownTelemetry()).resolves.toBeUndefined();

		const after = trace.getTracer('probe').startSpan('probe');
		expect(after.isRecording()).toBe(false);
		after.end();
	});
});
