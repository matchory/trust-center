import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createLabel } from '../../src/lib/server/access/labels';
import { assertFacts } from '../../src/lib/server/api/facts';
import { createToken } from '../../src/lib/server/api/tokens';
import { queryEvents } from '../../src/lib/server/audit';
import { createDb, type Db } from '../../src/lib/server/db';
import { apiToken, apiTokenLabel, domainLabel, label } from '../../src/lib/server/db/schema';
import { seedStaff } from '../setup/fixtures';

/**
 * Every fact change writes one event, and only a change writes one. Two
 * retractions of the same label that race each other remove one row between
 * them, so the log may narrate one retraction, not two: the log is
 * append-only, and an event for a transition that did not happen stays.
 *
 * The interleaving is forced rather than hoped for. A third connection holds
 * the fact row locked; both retractions read the row, then queue behind that
 * lock on their DELETE; only once both are seen waiting is the lock released.
 * The first DELETE removes the row, the second finds nothing to remove.
 */

let db: Db;
let close: () => Promise<void>;
let holder: Db;
let closeHolder: () => Promise<void>;
let labelId: string;
let tokenId: string;
const pattern = `race-${randomUUID().slice(0, 8)}.example`;

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	({ db: holder, close: closeHolder } = createDb(url));

	labelId = await createLabel(db, {
		key: `vetted-${randomUUID().slice(0, 8)}`,
		description: null
	});
	({ id: tokenId } = await createToken(db, {
		name: 'crm',
		capabilities: ['facts:write'],
		expiresAt: null,
		staffId: await seedStaff(db),
		labelIds: [labelId]
	}));
});

afterAll(async () => {
	await db.delete(domainLabel).where(eq(domainLabel.pattern, pattern));
	await db.delete(apiTokenLabel).where(eq(apiTokenLabel.tokenId, tokenId));
	await db.delete(apiToken).where(eq(apiToken.id, tokenId));
	await db.delete(label).where(inArray(label.id, [labelId]));
	await closeHolder();
	await close();
});

/**
 * Backends waiting on a lock in a statement on the fact table. Any statement,
 * not only the DELETE: a fix that locks the row when it reads it queues both
 * retractions there instead, and is the same interleaving.
 */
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
	await assertFacts(db, { tokenId, pattern, labelKeys: [key!] });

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

	const first = assertFacts(db, { tokenId, pattern, labelKeys: [] });
	const second = assertFacts(db, { tokenId, pattern, labelKeys: [] });

	// Both are queued on the row's lock: the interleaving the claim has to
	// survive.
	const deadline = Date.now() + 10_000;
	while ((await waitingOnFacts()) < 2) {
		if (Date.now() > deadline) throw new Error('the two retractions never both waited on the lock');
		await new Promise((resolve) => setTimeout(resolve, 20));
	}

	release();
	await holding;
	await Promise.all([first, second]);

	expect(await db.select().from(domainLabel).where(eq(domainLabel.pattern, pattern))).toEqual([]);

	const retracted = await queryEvents(db, { action: 'api.fact.retracted', actorId: tokenId });
	expect(retracted).toHaveLength(1);
});
