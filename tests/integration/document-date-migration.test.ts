import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';

// In a database of its own: migrated to BEFORE, seeded, then migrated the rest of the way.
const BEFORE = '0064_pending_action_descriptions';

let admin: postgres.Sql;
let name: string;
let db: Db;
let close: () => Promise<void>;
let folder: string;

beforeAll(async () => {
	const shared = process.env.TEST_DATABASE_URL;
	if (!shared) throw new Error('TEST_DATABASE_URL not set by global setup');

	admin = postgres(shared, { max: 1 });
	name = `document_date_${randomBytes(6).toString('hex')}`;
	await admin.unsafe(`CREATE DATABASE "${name}"`);
	const target = new URL(shared);
	target.pathname = `/${name}`;
	({ db, close } = createDb(target.toString()));

	// The migrator reads the journal, so cutting the journal cuts the folder.
	folder = await mkdtemp(join(tmpdir(), 'document-date-'));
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
});

afterAll(async () => {
	await close();
	await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
	await admin.end();
	await rm(folder, { recursive: true, force: true });
});

it('a document that exists keeps the date it showed', async () => {
	await db.execute(sql`INSERT INTO document_category (slug) VALUES ('dated')`);
	await db.execute(sql`
		INSERT INTO document (slug, category_id, updated_at)
		SELECT 'dated', id, '2026-02-03T04:05:06.789012Z' FROM document_category
	`);

	await migrate(db, { migrationsFolder: './drizzle' });

	const rows = await db.execute(sql`
		SELECT content_changed_at = '2026-02-03T04:05:06.789012Z'::timestamptz AS kept FROM document
	`);
	expect([...rows]).toEqual([{ kept: true }]);
});
