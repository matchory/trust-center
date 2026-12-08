import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { currentHorizon } from '../../src/lib/server/audit';
import type { Db } from '../../src/lib/server/db';

// The audit log's readers (the audit sink, egress fan-out, the activity API)
// read only below the horizon: the oldest transaction still open anywhere on
// the server. These two let a test wait for it, and hold it on purpose.

/**
 * Waits until every transaction that began before the call has ended, so each
 * row written so far sits below the horizon the readers filter on. A
 * transaction open anywhere on the server holds the horizon back for as long
 * as it runs, and the reader then rightly leaves a just-written row for a
 * later tick: a test that expects it in this tick has to wait first.
 *
 * Gives up after `timeoutMs` with the holders' own description, so a test
 * that fails here says what held the horizon instead of returning no batch.
 */
export async function awaitHorizon(db: Db, timeoutMs = 10_000): Promise<void> {
	// An id assigned now, not the snapshot's xmax: xmax counts only completed
	// transactions, so a holder still running would sit at the target and be
	// waited past. Every id below this one was handed out before the call.
	const [row] = (await db.execute(sql`SELECT pg_current_xact_id()::text AS target`)) as unknown as {
		target: string;
	}[];
	const target = BigInt(row!.target);
	const deadline = Date.now() + timeoutMs;

	while ((await currentHorizon(db)) <= target) {
		if (Date.now() > deadline) {
			const holders = await db.execute(sql`
				SELECT pid, backend_type, application_name, state, backend_xid::text AS xid,
				       left(query, 200) AS query
				FROM pg_stat_activity
				WHERE backend_xid IS NOT NULL AND backend_xid::text::bigint < ${target}
			`);
			throw new Error(`horizon held below ${target} by ${JSON.stringify(holders)}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

/**
 * Opens a transaction on its own connection and holds an id until released,
 * which keeps the horizon below every row written meanwhile. `marker` is the
 * connection's application_name, which awaitHorizon reports when it gives up.
 * Release is safe to call more than once.
 */
export async function holdHorizon(
	url: string,
	marker = 'hold-horizon'
): Promise<{ release: () => Promise<void> }> {
	const connection = postgres(url, { max: 1, connection: { application_name: marker } });
	let end!: () => void;
	const ended = new Promise<void>((resolve) => (end = resolve));
	let opened!: () => void;
	const open = new Promise<void>((resolve) => (opened = resolve));
	const transaction = connection.begin(async (tx) => {
		await tx`SELECT pg_current_xact_id()`;
		opened();
		await ended;
	});
	await open;

	let released: Promise<void> | undefined;
	return {
		release: () =>
			(released ??= (async () => {
				end();
				await transaction;
				await connection.end();
			})())
	};
}
