import { context, metrics, trace } from '@opentelemetry/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shutdownTelemetry, startTelemetry } from '../../src/lib/server/telemetry';

const off = { endpoint: undefined, serviceName: 'trust-center', headers: {}, sampleRatio: 1 };

// Port 9 is the discard port: well-formed, so `startTelemetry` builds a real
// exporter against it, but nothing listens there. The test below is careful
// to never queue anything for that exporter to send — see the comment on
// `first` — so this address is never actually dialled; it only has to be
// syntactically valid.
const on = {
	endpoint: 'http://127.0.0.1:9',
	serviceName: 'trust-center',
	headers: {},
	sampleRatio: 1
};

// `@opentelemetry/api` registers providers on `globalThis`, not per module
// graph, and tests/unit/telemetry-span.test.ts registers a recording tracer
// provider globally. If both files share a vitest worker process, the
// "registers nothing" assertion below would see that provider and fail for a
// reason unrelated to this file's code, so each disabled-path assertion here
// establishes its own precondition first.
// The context manager is global the same way; cleared so the active-span
// assertion below can only pass on the one `startTelemetry` installs.
beforeAll(() => {
	trace.disable();
	metrics.disable();
	context.disable();
});

// Mirrors the beforeAll: the "is idempotent" test below registers a real,
// recording provider on the same shared globalThis. Left in place, it would
// make every other unit test file's spans recording ones, depending on run
// order — so this file leaves the API exactly as disabled as it found it.
afterAll(() => {
	trace.disable();
	metrics.disable();
	context.disable();
});

describe('startTelemetry', () => {
	// The point of the whole design: a deployment with no collector loads no
	// SDK and registers no provider, so every call site stays a no-op.
	it('registers nothing when no endpoint is configured', async () => {
		await startTelemetry(off);

		// The API's own no-op provider has no `getActiveSpanProcessor`; asserting
		// on the delegate would couple to internals, so assert the observable
		// property instead: a span created now is not recording.
		const span = trace.getTracer('probe').startSpan('probe');
		expect(span.isRecording()).toBe(false);
		span.end();

		await shutdownTelemetry();
	});

	// 30 seconds rather than vitest's 5-second default, and the number is a
	// measurement rather than a guess (backlog TELEMETRY-PROVIDER-TIMEOUT).
	//
	// This case was failing intermittently — 3 of 6 full unit runs on an idle
	// machine — and the cost is `shutdownTelemetry()`, not the SDK import the
	// entry blamed. Timed separately under a full-suite run: the seven awaited
	// SDK imports take 79–131 ms, `startTelemetry` 100–232 ms, the second
	// (guarded) call 1 ms, and **shutdown 4.3–11.0 s**.
	//
	// The reason is `startTelemetry`'s four observable queue-depth gauges. A
	// reader's shutdown does a final collect, which invokes every one of them,
	// and each callback dynamically imports `db/instance` plus its domain module
	// — deliberately, so that importing telemetry never reaches for a connection
	// (see provider.ts). Here those imports are cold and go through Vite's module
	// runner while every other test file competes for the machine, so the
	// operation being timed is really four cold imports of the data layer.
	// Building the same two providers with **no instruments registered** shuts
	// down in ~1 ms, which is what rules out the exporters and the dead port.
	//
	// So this is a test-environment cost, not a product defect: in a running
	// deployment those modules are long since warm and the gauges query a live
	// database. Raising the budget is the honest fix — the alternative, not
	// registering the gauges, would test something other than what ships.
	it('is idempotent, so a second call does not stack providers', { timeout: 30_000 }, async () => {
		await expect(startTelemetry(on)).resolves.toBe(true);

		// The inverse of the disabled-path assertion: a provider is genuinely
		// registered now, so a freshly created span records. Deliberately never
		// `.end()`ed: BatchSpanProcessor only enqueues a span on end, and an
		// empty queue means shutdown's flush has nothing to export — no HTTP
		// attempt, no retry backoff against the dead port below.
		const first = trace.getTracer('probe').startSpan('probe');
		expect(first.isRecording()).toBe(true);

		// SDK 3's provider has no `register()` to install a context manager, so
		// `startTelemetry` installs one itself. Without it the span below is
		// created but never made active: every span is a root, and
		// `activeTraceId()` is undefined in every log line. Not ended, for the
		// reason `first` is not.
		trace.getTracer('probe').startActiveSpan('parent', (parent) => {
			expect(trace.getActiveSpan()).toBe(parent);
		});

		// The return value is the guard's own contract, not a side effect we
		// have to infer: `registerGlobal` silently refuses a second
		// registration of the same singleton, and `trace.disable()` /
		// `metrics.disable()` below clear whatever is registered regardless of
		// which objects `started` holds — so neither "a span still records"
		// nor "shutdown still resolves" can tell a stacked second provider
		// apart from a correctly-skipped one. `false` here is the only
		// observable proof the `started.length > 0` guard actually ran.
		await expect(startTelemetry(on)).resolves.toBe(false);

		// `first` was never ended, so nothing was ever queued in the batch
		// processor and there is nothing for shutdown's flush to export — no
		// HTTP attempt against the dead port above, so this resolves instead of
		// exercising the OTLP exporter's own retry/backoff.
		await expect(shutdownTelemetry()).resolves.toBeUndefined();

		// Shutdown must leave the module able to start again — i.e. tracing is
		// genuinely off, not just unflushed.
		const after = trace.getTracer('probe').startSpan('probe');
		expect(after.isRecording()).toBe(false);
		after.end();
	});
});
