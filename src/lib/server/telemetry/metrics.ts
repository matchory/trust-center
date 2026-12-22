import { metrics, type Attributes } from '@opentelemetry/api';

const METER_NAME = 'trust-center';

/** Built on first use: before `init` registers the provider it would stay a no-op forever. */
let instruments: ReturnType<typeof build> | undefined;

/** The SDK's default boundaries are in milliseconds; these durations are in seconds. */
const REQUEST_DURATION_BUCKETS = [
	0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10
];

const JOB_TICK_DURATION_BUCKETS = [0.01, 0.05, 0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300];

function build() {
	const meter = metrics.getMeter(METER_NAME);

	return {
		requestDuration: meter.createHistogram('http.server.request.duration', {
			description: 'Duration of inbound HTTP requests',
			unit: 's',
			advice: { explicitBucketBoundaries: REQUEST_DURATION_BUCKETS }
		}),
		jobTickDuration: meter.createHistogram('trustcenter.job.tick.duration', {
			description: 'Duration of one background job tick',
			unit: 's',
			advice: { explicitBucketBoundaries: JOB_TICK_DURATION_BUCKETS }
		}),
		jobTick: meter.createCounter('trustcenter.job.tick', {
			description: 'Background job ticks by outcome'
		}),
		egressDelivery: meter.createCounter('trustcenter.egress.delivery', {
			description: 'Event deliveries by outcome'
		}),
		egressDeliveryDuration: meter.createHistogram('trustcenter.egress.delivery.duration', {
			description: 'Duration of one event delivery attempt',
			unit: 's',
			advice: { explicitBucketBoundaries: REQUEST_DURATION_BUCKETS }
		}),
		egressFanout: meter.createCounter('trustcenter.egress.fanout', {
			description: 'Deliveries enqueued by fan-out'
		}),
		auditSinkBatch: meter.createCounter('trustcenter.auditsink.batch', {
			description: 'Audit batch shipments by sink and outcome'
		}),
		auditSinkDigestMismatch: meter.createCounter('trustcenter.auditsink.digest_mismatch', {
			description: 'Rebuilt batches whose digest no longer matches the recorded one'
		})
	};
}

function get() {
	return (instruments ??= build());
}

export function recordRequestDuration(attributes: Attributes, seconds: number): void {
	get().requestDuration.record(seconds, attributes);
}

/** `locked`: another replica held the lock and this tick correctly skipped. */
export function recordJobTick(input: {
	name: string;
	outcome: 'ok' | 'locked' | 'error';
	seconds: number;
}): void {
	const { jobTickDuration, jobTick } = get();

	jobTickDuration.record(input.seconds, { 'job.name': input.name });
	jobTick.add(1, { 'job.name': input.name, outcome: input.outcome });
}

/** The endpoint's id, never its name or host: those can hold an IP address. */
export function recordEgressDelivery(input: {
	endpointId: string;
	outcome: 'delivered' | 'failed' | 'skipped';
	seconds: number;
}): void {
	const attributes: Attributes = {
		'egress.endpoint_id': input.endpointId,
		outcome: input.outcome
	};

	get().egressDelivery.add(1, attributes);
	get().egressDeliveryDuration.record(input.seconds, attributes);
}

export function recordEgressFanout(enqueued: number): void {
	if (enqueued > 0) get().egressFanout.add(enqueued);
}

export function recordAuditSinkBatch(input: { sink: string; outcome: 'shipped' | 'failed' }): void {
	get().auditSinkBatch.add(1, { 'auditsink.sink': input.sink, outcome: input.outcome });
}

export function recordAuditSinkDigestMismatch(): void {
	get().auditSinkDigestMismatch.add(1);
}

export function resetInstruments(): void {
	instruments = undefined;
}

export function registerQueueDepthGauge(
	name: string,
	description: string,
	read: () => Promise<number>
): void {
	const gauge = metrics.getMeter(METER_NAME).createObservableGauge(name, { description });

	gauge.addCallback(async (result) => {
		result.observe(await read());
	});
}
