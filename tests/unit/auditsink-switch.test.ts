import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/lib/server/db';

const sinkEnabled = vi.fn(() => false);
const s3Configured = vi.fn(() => true);
const syslogConfigured = vi.fn(() => false);

vi.mock('../../src/lib/server/config', () => ({
	getConfig: () => ({
		baseUrl: 'https://trust.example.com',
		auditSink: {
			enabled: sinkEnabled(),
			batchRows: 1000,
			maxAgeMs: 900_000,
			maxBytes: 8_000_000,
			attestIntervalMs: 86_400_000,
			s3: s3Configured()
				? {
						bucket: 'audit',
						region: 'eu-central-1',
						accessKeyId: 'k',
						secretAccessKey: 's'
					}
				: undefined,
			syslog: syslogConfigured()
				? {
						host: 'siem.example.com',
						port: 6514,
						tls: true,
						facility: 'local0',
						maxMessageBytes: 8192,
						hostname: 'trust.example.com'
					}
				: undefined
		}
	})
}));

const buildBatch = vi.fn(async () => null);
const claimShipments = vi.fn(async () => [] as { batchId: string; sink: 's3'; attempts: number }[]);
const shipClaimed = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {});
const attestationDue = vi.fn(async () => false);
const buildAttestation = vi.fn(async () => ({ at: '2026-09-04T12:00:00.000Z' }));
const markAttested = vi.fn(async () => {});
const postponeAttestation = vi.fn(async () => {});
const attest = vi.fn(async () => {});

const assertActivityIdsFit = vi.fn(async () => {});
vi.mock('../../src/lib/server/audit/stream', async (original) => ({
	...(await original<typeof import('../../src/lib/server/audit/stream')>()),
	assertActivityIdsFit: () => assertActivityIdsFit()
}));

vi.mock('../../src/lib/server/auditsink/reader', () => ({
	buildBatch: () => buildBatch()
}));

vi.mock('../../src/lib/server/auditsink/ship', () => ({
	claimShipments: () => claimShipments(),
	shipClaimed: (...args: unknown[]) => shipClaimed(...args)
}));

vi.mock('../../src/lib/server/auditsink/attest', () => ({
	attestationDue: () => attestationDue(),
	buildAttestation: () => buildAttestation(),
	markAttested: () => markAttested(),
	postponeAttestation: () => postponeAttestation()
}));

vi.mock('../../src/lib/server/auditsink/s3', () => ({
	createS3Adapter: () => ({ name: 's3', ship: async () => null, attest: () => attest() })
}));

vi.mock('../../src/lib/server/auditsink/syslog', () => ({
	createSyslogAdapter: () => ({ name: 'syslog', ship: async () => null, attest: async () => {} })
}));

vi.mock('../../src/lib/server/telemetry', () => ({
	withSpan: (_name: string, _attributes: unknown, fn: () => Promise<void>) => fn()
}));

const db = {} as Db;
const { ActivityIdsUnfit } = await import('../../src/lib/server/audit/stream');
const { runAuditSinkBatch, runAuditSinkShip } = await import('../../src/lib/server/auditsink');

beforeEach(() => {
	vi.clearAllMocks();
	sinkEnabled.mockReturnValue(false);
	s3Configured.mockReturnValue(true);
	syslogConfigured.mockReturnValue(false);
});

describe('the audit sink kill switch', () => {
	it('reads nothing, claims nothing and attests nothing while the sink is off', async () => {
		await runAuditSinkBatch(db);
		await runAuditSinkShip(db);

		expect(buildBatch).not.toHaveBeenCalled();
		expect(claimShipments).not.toHaveBeenCalled();
		expect(attestationDue).not.toHaveBeenCalled();
		expect(shipClaimed).not.toHaveBeenCalled();
		expect(attest).not.toHaveBeenCalled();
	});

	it('does nothing when enabled with no sink configured', async () => {
		// The config parser refuses this pairing, but a sink not wired here must still not batch into a
		// void.
		sinkEnabled.mockReturnValue(true);
		s3Configured.mockReturnValue(false);

		await runAuditSinkBatch(db);
		await runAuditSinkShip(db);

		expect(buildBatch).not.toHaveBeenCalled();
		expect(claimShipments).not.toHaveBeenCalled();
	});

	it('reads and claims once enabled with a sink', async () => {
		sinkEnabled.mockReturnValue(true);

		await runAuditSinkBatch(db);

		expect(buildBatch).toHaveBeenCalledTimes(1);
		expect(claimShipments).toHaveBeenCalledTimes(1);
	});

	it('cuts no batch but still claims those already cut while the ids do not fit', async () => {
		sinkEnabled.mockReturnValue(true);
		assertActivityIdsFit.mockRejectedValueOnce(new ActivityIdsUnfit());
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

		await runAuditSinkBatch(db);

		expect(buildBatch).not.toHaveBeenCalled();
		expect(claimShipments).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]![0]).toContain('tools/rebuild-activity-ids.js');
		logged.mockRestore();
	});

	it('ships only what phase one claimed, and only outside the lock', async () => {
		sinkEnabled.mockReturnValue(true);
		claimShipments.mockResolvedValueOnce([{ batchId: 'b1', sink: 's3', attempts: 0 }]);

		await runAuditSinkBatch(db);
		expect(shipClaimed).not.toHaveBeenCalled();

		await runAuditSinkShip(db);
		expect(shipClaimed).toHaveBeenCalledTimes(1);
	});

	it('writes a due attestation in phase two, and stamps it after', async () => {
		sinkEnabled.mockReturnValue(true);
		attestationDue.mockResolvedValueOnce(true);

		await runAuditSinkBatch(db);
		expect(attest).not.toHaveBeenCalled();

		await runAuditSinkShip(db);
		expect(attest).toHaveBeenCalledTimes(1);
		expect(markAttested).toHaveBeenCalledTimes(1);
	});

	it('postpones an attestation the sink rejected, and does not mark it', async () => {
		sinkEnabled.mockReturnValue(true);
		attestationDue.mockResolvedValueOnce(true);
		attest.mockRejectedValueOnce(new Error('down'));

		await runAuditSinkBatch(db);
		await runAuditSinkShip(db);

		expect(attest).toHaveBeenCalledTimes(1);
		expect(markAttested).not.toHaveBeenCalled();
		expect(postponeAttestation).toHaveBeenCalledTimes(1);
	});

	it('does not re-ship the same claim on a later tick', async () => {
		sinkEnabled.mockReturnValue(true);
		claimShipments.mockResolvedValueOnce([{ batchId: 'b1', sink: 's3', attempts: 0 }]);

		await runAuditSinkBatch(db);
		await runAuditSinkShip(db);
		await runAuditSinkShip(db);

		expect(shipClaimed).toHaveBeenCalledTimes(1);
	});

	it('claims for syslog alone when only syslog is configured', async () => {
		sinkEnabled.mockReturnValue(true);
		s3Configured.mockReturnValue(false);
		syslogConfigured.mockReturnValue(true);

		await runAuditSinkBatch(db);

		expect(claimShipments).toHaveBeenCalledTimes(1);
		expect(buildBatch).toHaveBeenCalledTimes(1);
	});

	it('ships to both sinks when both are configured', async () => {
		sinkEnabled.mockReturnValue(true);
		syslogConfigured.mockReturnValue(true);
		claimShipments.mockResolvedValueOnce([{ batchId: 'b1', sink: 's3', attempts: 0 }]);

		await runAuditSinkBatch(db);
		await runAuditSinkShip(db);

		// The adapters themselves: the call count alone would pass with only S3 wired.
		expect(shipClaimed).toHaveBeenCalledTimes(1);
		const active = shipClaimed.mock.calls[0]?.[2] as { name: string }[];
		expect(active.map((adapter) => adapter.name)).toEqual(expect.arrayContaining(['s3', 'syslog']));
	});
});
