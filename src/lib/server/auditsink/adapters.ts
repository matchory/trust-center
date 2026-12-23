import { getConfig } from '../config';
import { createS3Adapter } from './s3';
import { createSyslogAdapter } from './syslog';
import { SINK_NAMES } from '../db/schema';
import type { AuditSinkAdapter } from './port';
import type { SinkName } from '../db/schema';

export function adapterFor(sink: SinkName): AuditSinkAdapter | null {
	const { auditSink } = getConfig();

	if (sink === 's3') return auditSink.s3 ? createS3Adapter(auditSink.s3) : null;

	return auditSink.syslog ? createSyslogAdapter(auditSink.syslog) : null;
}

export function activeAdapters(): AuditSinkAdapter[] {
	return SINK_NAMES.map(adapterFor).filter((adapter) => adapter !== null);
}
