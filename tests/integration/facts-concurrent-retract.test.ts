import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createLabel } from '../../src/lib/server/access/labels';
import { assertFacts } from '../../src/lib/server/api/facts';
import { queryEvents } from '../../src/lib/server/audit';
import { createDb, type Db } from '../../src/lib/server/db';
import { domainLabel, label } from '../../src/lib/server/db/schema';
import { createApiClient, deleteApiClients, type TestClient } from '../helpers/api-client';
import { seedStaff } from '../setup/fixtures';

/** Who the configuration this file writes is recorded against: a staff id the log only stores. */
const BY = { staffId: '00000000-0000-4000-8000-00000000b0b0' };

/**
 * Two racing retractions of one fact remove one row, so they write one event.
 * A third connection holds the row locked until both retractions wait on it.
 */

let db: Db;
let close: () => Promise<void>;
let holder: Db;
let closeHolder: () => Promise<void>;
let labelId: string;
let client: TestClient;
const pattern = `race-${randomUUID().slice(0, 8)}.example`;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	({ db: holder, close: closeHolder } = createDb(url));

	labelId = await createLabel(
		db,
		{
			key: `vetted-${randomUUID().slice(0, 8)}`,
			description: null
		},
		BY
	);
	client = await createApiClient(db, {
		scopes: ['facts:write'],
		staffId: await seedStaff(db),
		labelIds: [labelId]
	});
});

afterAll(async () => {
	await db.delete(domainLabel).where(eq(domainLabel.pattern, pattern));
	await deleteApiClients(db, [client.principalId]);
	await db.delete(label).where(inArray(label.id, [labelId]));
	await closeHolder();
	await close();
});

/** Backends waiting on a lock in any statement on the fact table. */
async function waitingOnFacts(): Promise<number> {
	const rows = await db.execute<{ n: string }>(sql`
		SELECT count(*)::text AS n FROM pg_stat_activity
		WHERE wait_event_type = 'Lock'
		  AND query ILIKE '%"domain_label"%'`);
	return Number(rows[0]?.n ?? 0);
}

it('two concurrent retractions of one fact write one retraction event', async () => {
	const [key] = (await db.select({ key: label.key }).from(label).where(eq(label.id, labelId))).map(
		(row) => row.key
	);
	await assertFacts(db, { ...client, pattern, labelKeys: [key!] });

	let release!: () => void;
	const released = new Promise<void>((resolve) => (release = resolve));
	let locked!: () => void;
	const isLocked = new Promise<void>((resolve) => (locked = resolve));

	const holding = holder.transaction(async (tx) => {
		await tx.execute(sql`SELECT id FROM domain_label WHERE pattern = ${pattern} FOR UPDATE`);
		locked();
		await released;
	});
	await isLocked;

	const first = assertFacts(db, { ...client, pattern, labelKeys: [] });
	const second = assertFacts(db, { ...client, pattern, labelKeys: [] });

	const deadline = Date.now() + 10_000;
	while ((await waitingOnFacts()) < 2) {
		if (Date.now() > deadline) throw new Error('the two retractions never both waited on the lock');
		await new Promise((resolve) => setTimeout(resolve, 20));
	}

	release();
	await holding;
	await Promise.all([first, second]);

	expect(await db.select().from(domainLabel).where(eq(domainLabel.pattern, pattern))).toEqual([]);

	const retracted = await queryEvents(db, {
		action: 'api.fact.retracted',
		actorId: client.principalId
	});
	expect(retracted).toHaveLength(1);
});
