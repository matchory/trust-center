import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { subscriptionByManageToken } from '../../src/lib/server/subscriptions';

/**
 * The migration that stops storing manage tokens as issued (F-21), against a
 * subscription confirmed before it: the link already in that subscriber's
 * mailbox must keep working, or an unsubscribe link dies on deploy.
 *
 * In a database of its own, migrated to the migration before, seeded, then
 * migrated the rest of the way through the same migrator boot uses.
 */
const BEFORE = '0051_service_principals';
const LEGACY_TOKEN = randomBytes(32).toString('base64url');

let admin: postgres.Sql;
let name: string;
let db: Db;
let close: () => Promise<void>;
let folder: string;
let subscriptionId: string;

beforeAll(async () => {
	const shared = process.env.TEST_DATABASE_URL;
	if (!shared) throw new Error('TEST_DATABASE_URL not set by global setup');

	admin = postgres(shared, { max: 1 });
	name = `manage_token_${randomBytes(6).toString('hex')}`;
	await admin.unsafe(`CREATE DATABASE "${name}"`);
	const target = new URL(shared);
	target.pathname = `/${name}`;
	({ db, close } = createDb(target.toString()));

	folder = await mkdtemp(join(tmpdir(), 'manage-token-'));
	await cp('./drizzle', folder, { recursive: true });
	const journalPath = join(folder, 'meta', '_journal.json');
	const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
		entries: { idx: number; tag: string }[];
	};
	const last = journal.entries.findIndex((entry) => entry.tag === BEFORE);
	if (last === -1) throw new Error(`${BEFORE} is not in the journal`);
	journal.entries = journal.entries.slice(0, last + 1);
	await writeFile(journalPath, JSON.stringify(journal));
	await migrate(db, { migrationsFolder: folder });

	const rows = (await db.execute(sql`
		INSERT INTO subscription (email, locale, confirmed_at, manage_token, last_notified_at)
		VALUES ('legacy@example.test', 'en', now(), ${LEGACY_TOKEN}, now())
		RETURNING id
	`)) as unknown as { id: string }[];
	subscriptionId = rows[0]!.id;

	await migrate(db, { migrationsFolder: './drizzle' });
});

afterAll(async () => {
	await close();
	await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
	await admin.end();
	await rm(folder, { recursive: true, force: true });
});

it('keeps a link mailed before the migration working', async () => {
	expect((await subscriptionByManageToken(db, LEGACY_TOKEN))?.id).toBe(subscriptionId);
});

it('leaves no manage token as issued in the database', async () => {
	const rows = await db.execute(sql`
		SELECT row_to_json(s)::text FROM subscription s
		UNION ALL
		SELECT row_to_json(t)::text FROM subscription_manage_token t
	`);
	expect(rows).toHaveLength(2);
	expect(JSON.stringify(rows)).not.toContain(LEGACY_TOKEN);
});
