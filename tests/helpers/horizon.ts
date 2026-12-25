import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { currentHorizon } from '../../src/lib/server/audit/stream';
import type { Db } from '../../src/lib/server/db';

/**
 * Audit readers see only rows below the oldest transaction open anywhere on the server, so a test
 * that expects a just-written row must wait for the transactions that began before it.
 */
export async function awaitHorizon(db: Db, timeoutMs = 10_000): Promise<void> {
	// An id assigned now, not the snapshot's xmax: xmax counts only completed transactions, so a
	// running holder would be waited past.
	const [row] = (await db.execute(sql`
		SELECT (pg_current_xact_id()::text::bigint + audit_event_xid_offset())::text AS target
	`)) as unknown as {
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
				WHERE backend_xid IS NOT NULL AND backend_xid::text::bigint + audit_event_xid_offset() < ${target}
			`);
			throw new Error(`horizon held below ${target} by ${JSON.stringify(holders)}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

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
