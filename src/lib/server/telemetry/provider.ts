import { context, diag, DiagLogLevel, metrics, trace } from '@opentelemetry/api';
import { SINK_NAMES } from '../db/schema/auditsink';
import type { SinkName } from '../db/schema/auditsink';
import type { AppConfig } from '../config';
import { registerQueueDepthGauge, resetInstruments } from './metrics';

let started: { shutdown: () => Promise<void> }[] = [];

/** Without a diag logger, the exporter's failures (a 401, a 404) are swallowed silently. */
function installDiagLogger(): void {
	const noop = () => {};

	diag.setLogger(
		{
			error: (message, ...args) =>
				console.error(
					JSON.stringify({
						level: 'error',
						scope: 'telemetry',
						message: [message, ...args.map(String)].join(' ')
					})
				),
			warn: noop,
			info: noop,
			debug: noop,
			verbose: noop
		},
		DiagLogLevel.ERROR
	);
}

/** Dynamic imports, so that importing telemetry never reaches the database. */
async function readQueueDepth(): Promise<number> {
	const [{ getDb }, { pendingCount }] = await Promise.all([
		import('../db/instance'),
		import('../mail/queue')
	]);

	return pendingCount(getDb());
}

export async function readLostMail(): Promise<number> {
	const [{ getDb }, { countUndelivered }] = await Promise.all([
		import('../db/instance'),
		import('../mail/undelivered')
	]);

	return (await countUndelivered(getDb())).failed;
}

async function readEgressQueueDepth(): Promise<number> {
	const [{ getDb }, { pendingDeliveryCount }] = await Promise.all([
		import('../db/instance'),
		import('../egress/deliver')
	]);

	return pendingDeliveryCount(getDb());
}

async function readSinkQueueDepth(sink: SinkName): Promise<number> {
	const [{ getDb }, { pendingShipments }] = await Promise.all([
		import('../db/instance'),
		import('../auditsink/ship')
	]);

	return (await pendingShipments(getDb(), sink)).count;
}

export async function startTelemetry(config: AppConfig['telemetry']): Promise<boolean> {
	if (!config.endpoint || started.length > 0) return false;

	installDiagLogger();

	const [
		{ resourceFromAttributes },
		{ ATTR_SERVICE_NAME },
		{ BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler, TracerProvider },
		{ AsyncLocalStorageContextManager },
		{ MeterProvider, PeriodicExportingMetricReader },
		{ OTLPTraceExporter },
		{ OTLPMetricExporter }
	] = await Promise.all([
		import('@opentelemetry/resources'),
		import('@opentelemetry/semantic-conventions'),
		import('@opentelemetry/sdk-trace'),
		import('@opentelemetry/context-async-hooks'),
		import('@opentelemetry/sdk-metrics'),
		import('@opentelemetry/exporter-trace-otlp-http'),
		import('@opentelemetry/exporter-metrics-otlp-http')
	]);

	const resource = resourceFromAttributes({ [ATTR_SERVICE_NAME]: config.serviceName });
	const headers = config.headers;

	const tracerProvider = new TracerProvider({
		resource,
		sampler: new ParentBasedSampler({
			root: new TraceIdRatioBasedSampler(config.sampleRatio)
		}),
		spanProcessors: [
			new BatchSpanProcessor({
				exporter: new OTLPTraceExporter({ url: `${config.endpoint}/v1/traces`, headers })
			})
		]
	});
	// The SDK 3 provider has no `register()`: without a context manager every span is a root.
	context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
	trace.setGlobalTracerProvider(tracerProvider);

	const meterProvider = new MeterProvider({
		resource,
		readers: [
			new PeriodicExportingMetricReader({
				exporter: new OTLPMetricExporter({ url: `${config.endpoint}/v1/metrics`, headers })
			})
		]
	});
	metrics.setGlobalMeterProvider(meterProvider);

	// Instruments built earlier are bound to the no-op meter and would never export.
	resetInstruments();

	registerQueueDepthGauge(
		'trustcenter.mail.queue.depth',
		'Outbound emails queued and not yet sent',
		readQueueDepth
	);
	registerQueueDepthGauge(
		'trustcenter.mail.failed',
		'Outbound emails given up on in the last seven days',
		readLostMail
	);
	// Registered even with egress off, as rows may still be pending.
	registerQueueDepthGauge(
		'trustcenter.egress.queue.depth',
		'Event deliveries queued and not yet delivered',
		readEgressQueueDepth
	);
	// One name per sink, as the gauge takes no attributes and a repeated name raises an OTel warning.
	for (const sink of SINK_NAMES) {
		registerQueueDepthGauge(
			`trustcenter.auditsink.${sink}.queue.depth`,
			`Audit batches not yet shipped to the ${sink} sink`,
			() => readSinkQueueDepth(sink)
		);
	}

	started = [tracerProvider, meterProvider];
	return true;
}

export async function shutdownTelemetry(): Promise<void> {
	const providers = started;
	started = [];
	if (providers.length === 0) return;

	try {
		await Promise.all(providers.map((provider) => provider.shutdown()));
	} finally {
		// The API still delegates to the stopped provider until it is disabled.
		trace.disable();
		metrics.disable();
		diag.disable();
		resetInstruments();
	}
}
