import { context, metrics, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
	AggregationTemporality,
	InMemoryMetricExporter,
	MeterProvider,
	PeriodicExportingMetricReader,
	type DataPoint
} from '@opentelemetry/sdk-metrics';
import {
	InMemorySpanExporter,
	SimpleSpanProcessor,
	TracerProvider,
	type ReadableSpan
} from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { resetInstruments } from '../../src/lib/server/telemetry/metrics';

/**
 * Providers live on `globalThis` and a second registration is silently refused, so one left by
 * another file would leave this exporter empty: hence `disable()` before and after.
 */
export function recordingSpans(): () => ReadableSpan[] {
	const exporter = new InMemorySpanExporter();

	beforeAll(() => {
		trace.disable();
		trace.setGlobalTracerProvider(
			new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
		);
		// Without a context manager `startActiveSpan` cannot make its span the active one.
		context.disable();
		context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
	});

	beforeEach(() => exporter.reset());

	afterAll(() => {
		trace.disable();
		context.disable();
	});

	return () => exporter.getFinishedSpans();
}

/**
 * `resetInstruments`: one built against the no-op meter stays a no-op for the life of the process.
 * Delta temporality: a cumulative reader exports earlier cases' points again.
 */
export function recordingMetrics(): {
	points: (name: string) => Promise<DataPoint<unknown>[]>;
} {
	const exporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
	const reader = new PeriodicExportingMetricReader({
		exporter,
		exportIntervalMillis: 600_000
	});

	async function reset(): Promise<void> {
		// Flushed first: an unflushed aggregation would surface in the next collect.
		await reader.forceFlush();
		exporter.reset();
	}

	beforeAll(() => {
		metrics.disable();
		metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
		resetInstruments();
	});

	beforeEach(reset);

	afterAll(() => metrics.disable());

	return {
		async points(name) {
			await reader.forceFlush();

			return (
				exporter
					.getMetrics()
					.flatMap((resource) => resource.scopeMetrics)
					.flatMap((scope) => scope.metrics)
					.filter((metric) => metric.descriptor.name === name)
					// TS cannot unify the union's differently typed `dataPoints` arrays.
					.flatMap((metric) => metric.dataPoints as DataPoint<unknown>[])
			);
		}
	};
}

/** `purgeRequester` cannot reach exported spans, so none may carry an identity. */
export function expectNoSensitiveAttributes(
	span: ReadableSpan | undefined,
	...alsoForbidden: string[]
): void {
	expect(span).toBeDefined();

	const values = [
		span?.name,
		span?.status.message,
		...Object.values(span?.attributes ?? {}).map(String)
	].filter((value): value is string => typeof value === 'string');

	expect(values).not.toHaveLength(0);
	expect(values.some((value) => value.includes('@'))).toBe(false);
	expect(values.some((value) => value.includes('token='))).toBe(false);
	expect(values.some((value) => /\d+\.\d+\.\d+\.\d+/.test(value))).toBe(false);

	for (const forbidden of alsoForbidden) {
		expect(values.some((value) => value.includes(forbidden))).toBe(false);
	}
}
