import { sql } from 'drizzle-orm';
import { getConfig } from '../config';
import { SINK_NAMES } from '../db/schema';
import { adapterFor } from './adapters';
import { lastAttestedAt } from './attest';
import { pendingShipments } from './ship';
import type { ObjectLockStatus } from './port';
import type { ShipmentErrorReason, SinkName } from '../db/schema';
import type { Db } from '../db';

export interface SinkStatus {
	name: SinkName;
	configured: boolean;
	pending: number;
	oldestPendingAt: Date | null;
	lastShippedAt: Date | null;
	/** A time of batches, not events: a long transaction's event can be older than shipped ones. */
	shippedThroughAt: Date | null;
	lastError: { reason: ShipmentErrorReason; statusCode: number | null } | null;
	digestMismatches: number;
	lastAttestedAt: Date | null;
	objectLock: ObjectLockStatus | null;
}

/** Never counted from the cursor: that scans the whole log and reads zero for a forged one. */
export interface SinkCoverage {
	unshippedTail: number | null;
	lastBatchAt: Date | null;
}

export const BACKLOG_THRESHOLD_MS = 6 * 60 * 60 * 1000;

export interface AuditSinkStatus {
	enabled: boolean;
	sinks: SinkStatus[];
	coverage: SinkCoverage;
}

const BACKLOG_CACHE_MS = 60_000;

let backlogCache: { at: number; value: { oldestAt: Date } | null } | null = null;

export function resetAuditSinkStatusCache(): void {
	backlogCache = null;
}

/** Unshipped rows only: an error on a row that shipped later is history. */
async function lastErrors(
	db: Db
): Promise<Map<string, { reason: ShipmentErrorReason; statusCode: number | null }>> {
	const rows = (await db.execute(sql`
		SELECT DISTINCT ON (sink) sink, last_error, last_status_code
		FROM audit_batch_shipment
		WHERE shipped_at IS NULL AND last_error IS NOT NULL
		ORDER BY sink, next_attempt_at DESC
	`)) as unknown as {
		sink: string;
		last_error: ShipmentErrorReason;
		last_status_code: number | null;
	}[];

	return new Map(
		rows.map((row) => [row.sink, { reason: row.last_error, statusCode: row.last_status_code }])
	);
}

async function shipmentFacts(
	db: Db
): Promise<
	Map<
		string,
		{ lastShippedAt: Date | null; shippedThroughAt: Date | null; digestMismatches: number }
	>
> {
	// Batches can ship out of order, so this is the newest shipped before the oldest pending.
	// Strictly before, as one tick can cut several batches under one `now()`.
	const rows = (await db.execute(sql`
		SELECT f.sink, f.last_shipped_at, f.digest_mismatches,
		       (SELECT max(b.created_at)
		        FROM audit_batch b
		        JOIN audit_batch_shipment s2
		          ON s2.batch_id = b.id AND s2.sink = f.sink AND s2.shipped_at IS NOT NULL
		        WHERE b.created_at < coalesce((
		          SELECT min(u.created_at) FROM audit_batch u
		          WHERE u.row_count > 0
		            AND NOT EXISTS (
		              SELECT 1 FROM audit_batch_shipment x
		              WHERE x.batch_id = u.id AND x.sink = f.sink AND x.shipped_at IS NOT NULL
		            )
		        ), 'infinity')
		       ) AS shipped_through_at
		FROM (
			SELECT sh.sink,
			       max(sh.shipped_at) AS last_shipped_at,
			       count(*) FILTER (WHERE sh.digest IS NOT NULL AND sh.digest <> b.digest)::int
			         AS digest_mismatches
			FROM audit_batch_shipment sh
			JOIN audit_batch b ON b.id = sh.batch_id
			GROUP BY sh.sink
		) f
	`)) as unknown as {
		sink: string;
		last_shipped_at: Date | string | null;
		shipped_through_at: Date | string | null;
		digest_mismatches: number;
	}[];

	return new Map(
		rows.map((row) => [
			row.sink,
			{
				lastShippedAt: row.last_shipped_at ? new Date(row.last_shipped_at) : null,
				shippedThroughAt: row.shipped_through_at ? new Date(row.shipped_through_at) : null,
				digestMismatches: row.digest_mismatches
			}
		])
	);
}

/** A lower bound: a late-committing row below the boundary can be unbatched too. */
async function unshippedTail(db: Db, batchedMaxSeq: string): Promise<number | null> {
	if (batchedMaxSeq === '0') return null;

	const rows = (await db.execute(sql`
		SELECT count(*)::int AS count
		FROM audit_event
		WHERE seq > ${BigInt(batchedMaxSeq)}
	`)) as unknown as { count: number }[];

	return rows[0]?.count ?? 0;
}

async function coverage(db: Db): Promise<SinkCoverage> {
	const batches = (await db.execute(sql`
		SELECT coalesce(max(max_seq), 0)::text AS max_seq,
		       max(created_at) AS last_at
		FROM audit_batch
	`)) as unknown as { max_seq: string; last_at: Date | string | null }[];

	return {
		unshippedTail: await unshippedTail(db, batches[0]?.max_seq ?? '0'),
		lastBatchAt: batches[0]?.last_at ? new Date(batches[0].last_at) : null
	};
}

/** Runs on every admin render: indexed queries only, never the network. */
export async function auditSinkBacklog(db: Db): Promise<{ oldestAt: Date } | null> {
	if (archiveMode() !== 'on') return null;

	const configured = SINK_NAMES.filter((sink) => adapterFor(sink) !== null);

	const cached = backlogCache;
	if (cached && Date.now() - cached.at < BACKLOG_CACHE_MS) return cached.value;

	const [pending, unqueued] = await Promise.all([
		Promise.all(configured.map((sink) => pendingShipments(db, sink))),
		oldestUnqueuedAt(db)
	]);
	const oldest = [...pending.map((row) => row.oldestAt), unqueued]
		.filter((at): at is Date => at !== null)
		.sort((a, b) => a.getTime() - b.getTime())[0];

	const value =
		!oldest || Date.now() - oldest.getTime() < BACKLOG_THRESHOLD_MS ? null : { oldestAt: oldest };
	backlogCache = { at: Date.now(), value };

	return value;
}

async function oldestUnqueuedAt(db: Db): Promise<Date | null> {
	const rows = (await db.execute(sql`
		SELECT at::text AS at
		FROM audit_event
		WHERE seq > (SELECT coalesce(max(max_seq), 0) FROM audit_batch)
		ORDER BY seq
		LIMIT 1
	`)) as unknown as { at: string }[];

	return rows[0] ? new Date(rows[0].at) : null;
}

/** A null backlog means "not behind" only when this is `on`. */
export function archiveMode(): 'off' | 'unconfigured' | 'on' {
	if (!getConfig().auditSink.enabled) return 'off';

	return SINK_NAMES.some((sink) => adapterFor(sink) !== null) ? 'on' : 'unconfigured';
}

export async function auditSinkStatus(db: Db): Promise<AuditSinkStatus> {
	const { auditSink } = getConfig();
	const adapters = new Map(SINK_NAMES.map((sink) => [sink, adapterFor(sink)]));

	const [pending, facts, errors, cover, attested, locks] = await Promise.all([
		Promise.all(SINK_NAMES.map((sink) => pendingShipments(db, sink))),
		shipmentFacts(db),
		lastErrors(db),
		coverage(db),
		Promise.all(SINK_NAMES.map((sink) => lastAttestedAt(db, sink))),
		Promise.all(
			SINK_NAMES.map(async (sink) => {
				const adapter = adapters.get(sink);

				return adapter?.objectLock ? await adapter.objectLock() : null;
			})
		)
	]);

	return {
		enabled: auditSink.enabled,
		coverage: cover,
		sinks: SINK_NAMES.map((sink, index) => ({
			name: sink,
			configured: adapters.get(sink) !== null,
			pending: pending[index]!.count,
			oldestPendingAt: pending[index]!.oldestAt,
			lastShippedAt: facts.get(sink)?.lastShippedAt ?? null,
			shippedThroughAt: facts.get(sink)?.shippedThroughAt ?? null,
			lastError: errors.get(sink) ?? null,
			digestMismatches: facts.get(sink)?.digestMismatches ?? 0,
			lastAttestedAt: attested[index] ?? null,
			objectLock: locks[index] ?? null
		}))
	};
}
