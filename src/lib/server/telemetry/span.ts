import {
	SpanKind,
	SpanStatusCode,
	isSpanContextValid,
	trace,
	type Attributes,
	type Span
} from '@opentelemetry/api';

/** Permanent: a collector's pipeline may route on it. */
const TRACER_NAME = 'trust-center';

export async function withSpan<T>(
	name: string,
	attributes: Attributes,
	fn: (span: Span) => Promise<T>,
	kind: SpanKind = SpanKind.INTERNAL
): Promise<T> {
	return trace.getTracer(TRACER_NAME).startActiveSpan(name, { attributes, kind }, async (span) => {
		try {
			return await fn(span);
		} catch (cause) {
			// Never the error's message or cause: both can hold personal data, and spans are exported.
			span.setStatus({ code: SpanStatusCode.ERROR });
			throw cause;
		} finally {
			span.end();
		}
	});
}

/** The no-op tracer's trace id is all zeroes, which would look like data in the audit log. */
export function activeTraceId(): string | undefined {
	const span = trace.getActiveSpan();
	if (!span) return undefined;

	const context = span.spanContext();
	return isSpanContextValid(context) ? context.traceId : undefined;
}
