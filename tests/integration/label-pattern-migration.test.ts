import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { seedStaff } from '../setup/fixtures';

// In a database of its own, migrated up to BEFORE, seeded, then migrated the rest of the way.
const BEFORE = '0044_dizzy_eddie_brock';

let admin: postgres.Sql;
let name: string;
let db: Db;
let close: () => Promise<void>;
let folder: string;

beforeAll(async () => {
	const shared = process.env.TEST_DATABASE_URL;
	if (!shared) throw new Error('TEST_DATABASE_URL not set by global setup');

	admin = postgres(shared, { max: 1 });
	name = `label_pattern_${randomBytes(6).toString('hex')}`;
	await admin.unsafe(`CREATE DATABASE "${name}"`);
	const target = new URL(shared);
	target.pathname = `/${name}`;
	({ db, close } = createDb(target.toString()));

	// The migrator reads the journal, so cutting it off there is enough.
	folder = await mkdtemp(join(tmpdir(), 'label-pattern-'));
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

describe('normalising domain_label.pattern', () => {
	it('keeps one row per fact in normal form, and the normal one where there was one', async () => {
		const staffId = await seedStaff(db);
		const tokens: Record<string, string> = {};
		for (const token of ['first', 'second', 'third']) {
			const [row] = (await db.execute(sql`
				INSERT INTO api_token (name, lookup, token_hash, capabilities, created_by)
				VALUES (${token}, ${randomUUID()}, 'x', ARRAY['facts:write'], ${staffId})
				RETURNING id
			`)) as unknown as { id: string }[];
			tokens[token] = row!.id;
		}
		const [customer] = (await db.execute(
			sql`INSERT INTO label (key) VALUES ('customer') RETURNING id`
		)) as unknown as { id: string }[];
		const [partner] = (await db.execute(
			sql`INSERT INTO label (key) VALUES ('partner') RETURNING id`
		)) as unknown as { id: string }[];

		const insert = (pattern: string, labelId: string, token: string, at: string) =>
			db.execute(sql`
				INSERT INTO domain_label (pattern, label_id, asserted_by, asserted_at)
				VALUES (${pattern}, ${labelId}, ${tokens[token]}, ${at}::timestamptz)
			`);
		await insert('acme.example', customer!.id, 'second', '2026-02-01');
		await insert('ACME.example', customer!.id, 'first', '2026-01-01');
		await insert(' acme.example ', customer!.id, 'third', '2026-03-01');
		await insert('Acme.Example', partner!.id, 'third', '2026-03-01');
		await insert('*.Globex.example', customer!.id, 'second', '2026-02-01');
		await insert('*.GLOBEX.EXAMPLE', customer!.id, 'first', '2026-01-01');
		await insert('initech.example', partner!.id, 'first', '2026-01-01');

		await migrate(db, { migrationsFolder: './drizzle' });

		const rows = (await db.execute(sql`
			SELECT l.key, d.pattern, t.name AS token
			FROM domain_label d
			JOIN label l ON l.id = d.label_id
			JOIN service_principal t ON t.id = d.asserted_by
			ORDER BY d.pattern, l.key
		`)) as unknown as { key: string; pattern: string; token: string }[];
		expect([...rows]).toEqual([
			{ key: 'customer', pattern: '*.globex.example', token: 'first' },
			{ key: 'customer', pattern: 'acme.example', token: 'second' },
			{ key: 'partner', pattern: 'acme.example', token: 'third' },
			{ key: 'partner', pattern: 'initech.example', token: 'first' }
		]);

		await expect(
			insert('Initech.example', customer!.id, 'first', '2026-04-01')
		).rejects.toMatchObject({ cause: { constraint_name: 'domain_label_pattern_normal' } });
	});
});
