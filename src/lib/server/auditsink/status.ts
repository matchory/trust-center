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
	/**
	 * Every batch queued up to this time has reached this sink — what the panel
	 * states as "everything queued up to {time} is archived". Null until a
	 * batch queued before every pending one has shipped. A batch merely cut,
	 * claimed, or shipped ahead of an earlier one does not move it.
	 *
	 * A time of the batches, not of the events in them, deliberately: an
	 * event's `at` is its transaction's start, and batches are cut in commit
	 * order, so a long transaction's event can sit outside every shipped batch
	 * with an `at` older than events inside one. No cheap query can make "every
	 * event before {time}" true; "every batch queued before {time}" is true by
	 * construction, because batches are cut one at a time under the job's lock.
	 */
	shippedThroughAt: Date | null;
	lastError: { reason: ShipmentErrorReason; statusCode: number | null } | null;
	digestMismatches: number;
	/** Null when the transport has no such notion, or is not configured. */
	objectLock: ObjectLockStatus | null;
}

/**
 * Deliberately **not** "rows not yet batched" evaluated from the keyset. That
 * figure would be an unindexable sequential scan on every render — `xmin` is a
 * system column — and it would read zero in exactly the two cases that matter:
 * a forged cursor (§2.1) and a period when the sink was off (§3.4). Counting
 * the log above what the batches recorded detects both.
 *
 * `unshippedTail` is that count, and it is not the rejected figure: its
 * boundary is the `max_seq` the batches themselves recorded, not the keyset, so
 * it is an index range on `seq` and reads *large* — never zero — for a period
 * when the sink was off.
 */
export interface SinkCoverage {
	/** Null when no batch covers any event; see `unshippedTail`. */
	unshippedTail: number | null;
	lastBatchAt: Date | null;
	lastAttestedAt: Date | null;
}

/**
 * Six hours. §3.1 puts the sink's latency budget at minutes to hours, so a
 * batch still waiting after six is not a quiet deployment — it is a stuck one.
 * Deliberately far above the 15-minute default batch age, so the ordinary
 * rhythm never raises it.
 */
export const BACKLOG_THRESHOLD_MS = 6 * 60 * 60 * 1000;

export interface AuditSinkStatus {
	enabled: boolean;
	sinks: SinkStatus[];
	coverage: SinkCoverage;
}

/**
 * How long a backlog answer is reused, per replica.
 *
 * The badge answers one question — is the oldest pending batch older than
 * `BACKLOG_THRESHOLD_MS` — and that is a quantity measured in hours, so an
 * answer up to a minute old cannot mislead anyone: a sink that is stuck stays
 * stuck, and a sink that recovers drops the badge one window later. It is also
 * advisory: nothing writes on it and no decision hangs off it, which is what
 * makes per-replica memory safe — two replicas may disagree for a minute about
 * a state that persists for hours, and neither is wrong in a way that matters.
 *
 * The alternatives were worse. Storing the answer for the whole fleet means a
 * write from a page render, and a stored answer goes stale exactly when the
 * job that would refresh it has stopped — which is the failure the badge
 * exists to show. Streaming the promise from the layout load hides the latency
 * without removing the query.
 */
const BACKLOG_CACHE_MS = 60_000;

let backlogCache: { at: number; value: { oldestAt: Date } | null } | null = null;

/** Exposed for tests; production never needs to forget the badge's answer. */
export function resetAuditSinkStatusCache(): void {
	backlogCache = null;
}

/**
 * The most recent failure a sink is still carrying. Scoped to unshipped rows:
 * an error on a row that later shipped is history, and showing it would have
 * the panel report a healthy sink as failing forever.
 */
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
		// Plain text in the column, and typed by its only writer: the shipper
		// records a `SinkError`'s reason and nothing else.
		last_error: ShipmentErrorReason;
		last_status_code: number | null;
	}[];

	return new Map(
		rows.map((row) => [row.sink, { reason: row.last_error, statusCode: row.last_status_code }])
	);
}

/**
 * Shipments whose stored digest disagrees with the batch's — §4.3's detected
 * erasures, counted from the rows rather than from the metric so the panel
 * still reports them on a deployment with no collector, which is most of them
 * (§9).
 */
async function shipmentFacts(
	db: Db
): Promise<
	Map<
		string,
		{ lastShippedAt: Date | null; shippedThroughAt: Date | null; digestMismatches: number }
	>
> {
	// A contiguous watermark, not the newest batch shipped: a failed batch
	// backs off past the next one's retry, so batches can ship out of order,
	// and the panel must not claim across that gap. It is the newest shipped
	// batch queued strictly before the oldest batch still pending for that
	// sink — the same "pending" as `pendingShipments`. Strictly, because one
	// tick can cut several batches under one `now()`.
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

/**
 * The exact number of audit events above the highest sequence any batch
 * covers — the log's uncovered tail.
 *
 * This replaced `count(*)` over the whole of `audit_event`, which was this
 * panel's one unbounded scan: the table is append-only, never pruned, and
 * grows with the deployment's age, so the panel got slower forever and no
 * cache could fix that, only defer it (B1 §4.1). Retiring it needed the panel
 * to stop promising a ledger total, which is a decision about what is
 * asserted, not a refactor — taken because the total is not a figure an
 * operator acts on. Nobody remediates 4.2 million events; they remediate the
 * 900 that have not left the box.
 *
 * Three properties, in the order they were argued:
 *
 * - **Exact.** Every batched row has `seq <= max_seq` of its own batch, so
 *   every row above the greatest recorded `max_seq` is certainly in no batch
 *   and certainly unshipped. It is a lower bound on "unbatched" rather than
 *   the whole of it, because `seq` is issued in request order and not in
 *   commit order — a late-committing row below the boundary can still be
 *   unbatched, which is exactly why the batch cursor is `(xmin, seq)` and not
 *   `seq` alone (spec §2.1). Counting *those* means the `xmin` scan §10
 *   rejects; this counts the tail it names, exactly.
 * - **Bounded by the gap, not by the ledger.** `seq > boundary` is an index
 *   range on `audit_event_seq_unique` (drizzle/0003). Measured on a 2M-row
 *   ledger: the whole-ledger count was 1,573 buffers and 57ms, and 4,151
 *   buffers once 200k rows sat outside the visibility map; a 900-row tail is
 *   9 to 20 buffers and 0.13ms, and stays there however old the ledger gets.
 *   A large gap costs in proportion — a 1M-row tail is 2,744 buffers and 35ms
 *   — and that is the honest shape: the cost tracks the thing the operator is
 *   being asked to fix, and falls back to nothing when they fix it.
 * - **Uncached.** Nothing to amortise, and a memo would hold the figure stale
 *   for its window precisely while a sink falls behind, which is the one
 *   moment this number is read.
 *
 * Null when no batch covers any event, which is the default deployment: the
 * sink is off, nothing was ever cut, and there is no boundary. "Everything is
 * outstanding" is true there, but stating it as a count would both restore the
 * unbounded scan and read as an alarm against a deployment that never asked
 * for a sink (§9's honesty note). The panel says so in words instead.
 */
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
	const [batches, attested] = await Promise.all([
		db.execute(sql`
			SELECT coalesce(max(max_seq), 0)::text AS max_seq,
			       max(created_at) AS last_at
			FROM audit_batch
		`) as unknown as Promise<{ max_seq: string; last_at: Date | string | null }[]>,
		lastAttestedAt(db)
	]);

	return {
		// Sequential to the two above, and necessarily so: its boundary is what
		// the batch query answers. One extra round trip on a deployment that has
		// cut a batch, none on one that has not.
		unshippedTail: await unshippedTail(db, batches[0]?.max_seq ?? '0'),
		lastBatchAt: batches[0]?.last_at ? new Date(batches[0].last_at) : null,
		lastAttestedAt: attested
	};
}

/**
 * The badge's question alone, for the admin navigation: has anything waited
 * longer than the threshold — a batch a configured sink has not received, or an
 * event no batch has taken yet? The second half is what notices the batch job
 * itself stopping: then nothing is pending to any sink, and the shipments alone
 * would keep reading healthy while the unqueued tail grows.
 *
 * Separate from `auditSinkStatus` because it runs on **every** admin page
 * render, so it must stay one indexed query and must never reach the network —
 * no object-lock probe, no per-sink facts. It exists because on a default
 * deployment there is no metrics collector at all (§9), which would otherwise
 * leave "the compliance record silently stopped leaving the box" visible only
 * to an operator who opens one particular page.
 *
 * Every-render is now every-`BACKLOG_CACHE_MS`-per-replica (B1 §4.2), and the
 * healthy answer is cached too — that is the answer nearly every render gets,
 * so caching only a raised badge would have saved nothing.
 */
export async function auditSinkBacklog(db: Db): Promise<{ oldestAt: Date } | null> {
	if (archiveMode() !== 'on') return null;

	const configured = SINK_NAMES.filter((sink) => adapterFor(sink) !== null);

	// Both guards stay ahead of the memo, so an off deployment — the default —
	// still runs no query and stores nothing, and the first render after an
	// operator switches the sink on asks for real.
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

/**
 * When the oldest event above every batch's boundary was recorded — the head of
 * the tail `unshippedTail` counts. One row by `seq` order, so the unique index
 * answers it from the boundary forward whatever the ledger's age: the badge's
 * hot path may not scan the ledger (B1 §4.1). A late-committing row below the
 * boundary is not seen, the same lower bound the tail states.
 */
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

/**
 * Whether anything is being archived at all. A null backlog means "not behind"
 * only in `on`; a page that reads it in the other two would tell an operator
 * whose archive is off, the default, that it is up to date.
 */
export function archiveMode(): 'off' | 'unconfigured' | 'on' {
	if (!getConfig().auditSink.enabled) return 'off';

	return SINK_NAMES.some((sink) => adapterFor(sink) !== null) ? 'on' : 'unconfigured';
}

/**
 * Everything §10's read-only panel shows, in one call. Read concurrently, the
 * shape `listEndpoints` uses for the same reason: these are independent
 * queries and a page render should cost one round trip, not six — two once a
 * batch exists, because the tail's boundary comes from the batch query.
 *
 * The object-lock probe is the one part that can reach the network, and it is
 * memoised per process inside the adapter — a render is not an S3 round trip
 * after the first.
 */
export async function auditSinkStatus(db: Db): Promise<AuditSinkStatus> {
	const { auditSink } = getConfig();
	const adapters = new Map(SINK_NAMES.map((sink) => [sink, adapterFor(sink)]));

	const [pending, facts, errors, cover, locks] = await Promise.all([
		Promise.all(SINK_NAMES.map((sink) => pendingShipments(db, sink))),
		shipmentFacts(db),
		lastErrors(db),
		coverage(db),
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
			objectLock: locks[index] ?? null
		}))
	};
}
