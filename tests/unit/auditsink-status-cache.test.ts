import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/lib/server/db';

/** Mocked, because the property is which queries are not run. */
const sinkEnabled = vi.fn(() => true);
const s3Configured = vi.fn(() => true);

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
			syslog: undefined
		}
	})
}));

vi.mock('../../src/lib/server/auditsink/s3', () => ({
	createS3Adapter: () => ({ name: 's3', ship: async () => null, attest: async () => {} })
}));

vi.mock('../../src/lib/server/auditsink/syslog', () => ({
	createSyslogAdapter: () => ({ name: 'syslog', ship: async () => null, attest: async () => {} })
}));

const pendingShipments = vi.fn(async () => ({ count: 0, oldestAt: null as Date | null }));

vi.mock('../../src/lib/server/auditsink/ship', () => ({
	pendingShipments: (...args: unknown[]) => pendingShipments(...(args as []))
}));

vi.mock('../../src/lib/server/auditsink/attest', () => ({
	lastAttestedAt: async () => null
}));

const { auditSinkBacklog, auditSinkStatus, resetAuditSinkStatusCache, BACKLOG_THRESHOLD_MS } =
	await import('../../src/lib/server/auditsink/status');

let batchedMaxSeq = '0';
let unqueuedAt: string | null = null;
let tailCount = 0;
let queries: string[] = [];

/**
 * Told apart by text, not call order: a positional fake would still pass after the query that
 * matters moved.
 */
const db = {
	execute: (query: unknown) => {
		// `JSON.stringify` throws on the bound `bigint`.
		const text = JSON.stringify(query, (_, value) =>
			typeof value === 'bigint' ? value.toString() : value
		);
		queries.push(text);

		if (text.includes('audit_batch_shipment')) return Promise.resolve([]);
		if (text.includes('ORDER BY seq')) {
			return Promise.resolve(unqueuedAt === null ? [] : [{ at: unqueuedAt }]);
		}
		if (text.includes('FROM audit_batch')) {
			return Promise.resolve([{ max_seq: batchedMaxSeq, last_at: null }]);
		}
		if (text.includes('count(*)')) return Promise.resolve([{ count: tailCount }]);

		return Promise.resolve([]);
	}
} as unknown as Db;

const ledgerQueries = () => queries.filter((text) => text.includes('audit_event'));

const tailQueries = () => ledgerQueries().filter((text) => text.includes('count(*)'));

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers();
	sinkEnabled.mockReturnValue(true);
	s3Configured.mockReturnValue(true);
	pendingShipments.mockResolvedValue({ count: 0, oldestAt: null });
	resetAuditSinkStatusCache();
	queries = [];
	batchedMaxSeq = '0';
	unqueuedAt = null;
	tailCount = 0;
});

afterAll(() => {
	vi.useRealTimers();
});

describe('the audit sink nav badge', () => {
	it('runs no query at all while the sink is off', async () => {
		sinkEnabled.mockReturnValue(false);

		expect(await auditSinkBacklog(db)).toBeNull();
		expect(pendingShipments).not.toHaveBeenCalled();
		expect(queries).toHaveLength(0);
	});

	it('runs no query when enabled with no sink configured', async () => {
		s3Configured.mockReturnValue(false);

		expect(await auditSinkBacklog(db)).toBeNull();
		expect(pendingShipments).not.toHaveBeenCalled();
	});

	it('does not cache while the sink is off, so switching it on is not delayed', async () => {
		sinkEnabled.mockReturnValue(false);
		await auditSinkBacklog(db);

		sinkEnabled.mockReturnValue(true);
		await auditSinkBacklog(db);

		expect(pendingShipments).toHaveBeenCalledTimes(1);
	});

	it('asks once for a burst of admin page renders', async () => {
		const stuckSince = new Date(Date.now() - BACKLOG_THRESHOLD_MS - 60_000);
		pendingShipments.mockResolvedValue({ count: 4, oldestAt: stuckSince });

		const first = await auditSinkBacklog(db);
		const second = await auditSinkBacklog(db);

		expect(first).toEqual({ oldestAt: stuckSince });
		expect(second).toEqual({ oldestAt: stuckSince });
		expect(pendingShipments).toHaveBeenCalledTimes(1);
	});

	it('caches the healthy answer too, which is the case every deployment renders', async () => {
		await auditSinkBacklog(db);
		expect(await auditSinkBacklog(db)).toBeNull();

		expect(pendingShipments).toHaveBeenCalledTimes(1);
	});

	it('raises an event no batch has taken, when nothing is pending to any sink', async () => {
		const since = new Date(Date.now() - BACKLOG_THRESHOLD_MS - 60_000);
		unqueuedAt = since.toISOString();

		expect(await auditSinkBacklog(db)).toEqual({ oldestAt: since });
	});

	it('stays silent for a backlog younger than the threshold', async () => {
		pendingShipments.mockResolvedValue({
			count: 2,
			oldestAt: new Date(Date.now() - BACKLOG_THRESHOLD_MS + 60_000)
		});

		expect(await auditSinkBacklog(db)).toBeNull();
	});

	it('raises a newly stuck sink within the cache window', async () => {
		await auditSinkBacklog(db);
		const stuckSince = new Date(Date.now() - BACKLOG_THRESHOLD_MS - 60_000);
		pendingShipments.mockResolvedValue({ count: 9, oldestAt: stuckSince });

		vi.advanceTimersByTime(61_000);

		expect(await auditSinkBacklog(db)).toEqual({ oldestAt: stuckSince });
		expect(pendingShipments).toHaveBeenCalledTimes(2);
	});

	it('drops the badge again once the sink has caught up', async () => {
		pendingShipments.mockResolvedValue({
			count: 4,
			oldestAt: new Date(Date.now() - BACKLOG_THRESHOLD_MS - 60_000)
		});
		await auditSinkBacklog(db);

		pendingShipments.mockResolvedValue({ count: 0, oldestAt: null });
		vi.advanceTimersByTime(61_000);

		expect(await auditSinkBacklog(db)).toBeNull();
	});
});

describe("the coverage panel's unshipped tail", () => {
	it('counts only above the last batched sequence, and reads the ledger nowhere else', async () => {
		batchedMaxSeq = '2';
		tailCount = 1;

		const status = await auditSinkStatus(db);

		expect(status.coverage.unshippedTail).toBe(1);
		expect(tailQueries()).toHaveLength(1);
		expect(tailQueries()[0]).toContain('seq >');
		expect(ledgerQueries()).toHaveLength(1);
	});

	it('counts nothing at all while no batch covers any event', async () => {
		// With no batch there is no boundary, so a tail would count the whole ledger.
		const status = await auditSinkStatus(db);

		expect(status.coverage.unshippedTail).toBeNull();
		expect(ledgerQueries()).toHaveLength(0);
	});

	it('answers from the ledger on every render, memoising nothing', async () => {
		// Uncached, unlike the badge: a memo would go stale just while a sink falls behind.
		batchedMaxSeq = '2';
		tailCount = 1;
		await auditSinkStatus(db);

		tailCount = 5;

		expect((await auditSinkStatus(db)).coverage.unshippedTail).toBe(5);
		expect(tailQueries()).toHaveLength(2);
	});

	it('reports a fresh deployment as no tail rather than throwing', async () => {
		const status = await auditSinkStatus(db);

		expect(status.coverage.unshippedTail).toBeNull();
		expect(status.coverage.lastBatchAt).toBeNull();
	});
});
