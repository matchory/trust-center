import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { recordEvent } from '../../src/lib/server/audit';
import { ActivityIdsUnfit, activityIdsFit } from '../../src/lib/server/audit/stream';
import { buildBatch } from '../../src/lib/server/auditsink/reader';
import { rebuildBatch } from '../../src/lib/server/auditsink/ship';
import { createDb, type Db } from '../../src/lib/server/db';
import { auditEvent, eventDelivery, eventEndpoint } from '../../src/lib/server/db/schema';
import { createEndpoint } from '../helpers/egress';
import { fanOut } from '../../src/lib/server/egress/fanout';
import { awaitHorizon } from '../helpers/horizon';
import { postgresServer, startMigrated } from '../setup/pg';
import type { SinkBatch } from '../../src/lib/server/auditsink/port';

const run = promisify(execFile);

let source: StartedPostgreSqlContainer;
let target: StartedPostgreSqlContainer;
const open: (() => Promise<void>)[] = [];

function connect(container: StartedPostgreSqlContainer): Db {
	const { db, close } = createDb(container.getConnectionUri());
	open.push(close);
	return db;
}

beforeAll(async () => {
	[source, target] = await Promise.all([startMigrated(postgresServer()), postgresServer().start()]);
});

afterAll(async () => {
	for (const close of open) await close();
	await Promise.all([source?.stop(), target?.stop()]);
});

const options = { batchRows: 1000, maxAgeMs: 0, maxBytes: 8e6 };

const record = (db: Db, action: string, actorId?: string) =>
	recordEvent(db, {
		action,
		actor: actorId ? { type: 'requester', id: actorId } : { type: 'system', id: null }
	});

async function spendTransactions(db: Db, count: number): Promise<void> {
	await db.execute(
		sql.raw(
			`DO $$ BEGIN FOR i IN 1..${count} LOOP PERFORM pg_current_xact_id(); COMMIT; END LOOP; END $$`
		)
	);
}

async function nextId(db: Db): Promise<bigint> {
	const [row] = (await db.execute(
		sql`SELECT pg_snapshot_xmax(pg_current_snapshot())::text AS id`
	)) as unknown as { id: string }[];
	return BigInt(row!.id);
}

const lines = (batch: SinkBatch | null): { action: string; actor_id: string | null }[] =>
	new TextDecoder()
		.decode(batch!.body)
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line));

async function queuedActions(db: Db): Promise<string[]> {
	const rows = await db
		.select({ action: auditEvent.action })
		.from(eventDelivery)
		.innerJoin(auditEvent, eq(auditEvent.seq, eventDelivery.auditSeq))
		.orderBy(auditEvent.seq);
	return rows.map((row) => row.action);
}

it('goes on where every reader stopped, after a dump is loaded into a server that has counted less far', async () => {
	const before = connect(source);
	await spendTransactions(before, 3000);

	await createEndpoint(before, ['restore.*']);
	const kept = crypto.randomUUID();
	const person = crypto.randomUUID();
	await record(before, 'restore.kept', kept);
	await record(before, 'restore.shipped', person);
	await awaitHorizon(before);
	const shipped = await buildBatch(before, options);
	await before.transaction((tx) => fanOut(tx));
	expect(lines(shipped).map((line) => line.action)).toEqual(['restore.kept', 'restore.shipped']);
	expect(await queuedActions(before)).toEqual(['restore.kept', 'restore.shipped']);

	await before.update(auditEvent).set({ actorId: null }).where(eq(auditEvent.actorId, person));
	await record(before, 'restore.unread');

	const dump = await source.exec([
		'pg_dump',
		'--no-owner',
		'-U',
		source.getUsername(),
		source.getDatabase()
	]);
	expect(dump.exitCode).toBe(0);
	await target.copyContentToContainer([{ content: dump.stdout, target: '/tmp/dump.sql' }]);
	const load = await target.exec([
		'psql',
		'-v',
		'ON_ERROR_STOP=1',
		'-U',
		target.getUsername(),
		'-d',
		target.getDatabase(),
		'-f',
		'/tmp/dump.sql'
	]);
	expect(load.exitCode, load.output).toBe(0);

	const after = connect(target);
	expect(await nextId(after)).toBeLessThan(3000n);

	expect(await activityIdsFit(after)).toBe(false);
	await expect(buildBatch(after, options)).rejects.toThrow(ActivityIdsUnfit);
	await expect(after.transaction((tx) => fanOut(tx))).rejects.toThrow(ActivityIdsUnfit);

	// Once this server has counted past the restored ids, only the ids themselves tell.
	await record(after, 'restore.meanwhile');
	await spendTransactions(after, 4000);
	await record(after, 'restore.later');
	expect(await activityIdsFit(after)).toBe(false);
	await expect(buildBatch(after, options)).rejects.toThrow(ActivityIdsUnfit);

	await run(process.execPath, ['tools/rebuild-activity-ids.js'], {
		env: { ...process.env, DATABASE_URL: target.getConnectionUri() }
	});
	await record(after, 'restore.after');
	await awaitHorizon(after);

	const batch = await buildBatch(after, options);
	expect(lines(batch).map((line) => [line.action, line.actor_id])).toEqual([
		['restore.shipped', null],
		['restore.unread', null],
		['restore.later', null],
		['restore.meanwhile', null],
		['activity_ids.rebuilt', null],
		['restore.after', null]
	]);

	// The deliveries swept, so nothing but the cursor keeps the old events from being queued again.
	await after.delete(eventDelivery);
	await after.transaction((tx) => fanOut(tx));
	expect(await queuedActions(after)).toEqual([
		'restore.unread',
		'restore.meanwhile',
		'restore.later',
		'restore.after'
	]);

	const again = await rebuildBatch(after, shipped!.id);
	expect(lines(again).map((line) => [line.action, line.actor_id])).toEqual([
		['restore.kept', kept],
		['restore.shipped', null]
	]);
	expect(again.manifest.cursor).toEqual(shipped!.manifest.cursor);
	expect(await buildBatch(after, options)).toBeNull();

	const [endpoint] = await after.select().from(eventEndpoint);
	expect(endpoint!.cursorXid).toBeGreaterThan(3000n);
});
