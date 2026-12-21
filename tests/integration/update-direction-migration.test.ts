import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';

/**
 * drizzle/0059, against links written before it: each existing link between
 * an update and a subprocessor gets the direction the old date rule credited
 * it with, read from the post's date (a draft's from when it was written)
 * against the subprocessor's end.
 *
 * In a database of its own, migrated to the migration before, seeded with
 * links that have no direction, then migrated the rest of the way.
 */
const BEFORE = '0058_subprocessor_domain_and_logo';

let admin: postgres.Sql;
let name: string;
let db: Db;
let close: () => Promise<void>;
let folder: string;

beforeAll(async () => {
	const shared = process.env.TEST_DATABASE_URL;
	if (!shared) throw new Error('TEST_DATABASE_URL not set by global setup');

	admin = postgres(shared, { max: 1 });
	name = `update_direction_${randomBytes(6).toString('hex')}`;
	await admin.unsafe(`CREATE DATABASE "${name}"`);
	const target = new URL(shared);
	target.pathname = `/${name}`;
	({ db, close } = createDb(target.toString()));

	// The migrations folder cut off after BEFORE: the journal is what the
	// migrator reads, so a journal that ends there is a folder that ends there.
	folder = await mkdtemp(join(tmpdir(), 'update-direction-'));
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

async function subprocessor(slug: string, startedAt: string | null, endedAt: string | null) {
	const [row] = (await db.execute(sql`
		INSERT INTO subprocessor (slug, name, legal_entity, country, region, started_at, ended_at, published)
		VALUES (${slug}, ${slug}, ${slug}, 'DE', 'EU', ${startedAt}, ${endedAt}, true)
		RETURNING id
	`)) as unknown as { id: string }[];
	return row!.id;
}

async function post(slug: string, publishedAt: string | null, createdAt: string) {
	const [row] = (await db.execute(sql`
		INSERT INTO update_post (slug, kind, published_at, created_at)
		VALUES (${slug}, 'subprocessor', ${publishedAt}, ${createdAt})
		RETURNING id
	`)) as unknown as { id: string }[];
	return row!.id;
}

describe('recording what each existing post announces', () => {
	it('reads the direction from where the post fell against the end', async () => {
		const ended = await subprocessor('ended', '2026-01-01T00:00:00Z', '2026-03-01T00:00:00Z');
		const running = await subprocessor('running', '2026-01-01T00:00:00Z', null);

		const links = {
			// On or after the end: the removal, the only link the old rule gave it.
			afterEnd: [await post('after-end', '2026-04-01T00:00:00Z', '2026-04-01T00:00:00Z'), ended],
			atEnd: [await post('at-end', '2026-03-01T00:00:00Z', '2026-02-20T00:00:00Z'), ended],
			// Between the start and the end: the addition.
			between: [await post('between', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z'), ended],
			// Ahead of the start: an addition announced in advance.
			ahead: [await post('ahead', '2025-12-01T00:00:00Z', '2025-12-01T00:00:00Z'), running],
			// A draft has no date; when it was written decides.
			draftAfterEnd: [await post('draft-after', null, '2026-05-01T00:00:00Z'), ended],
			draftBefore: [await post('draft-before', null, '2026-01-15T00:00:00Z'), ended]
		};
		for (const [postId, subprocessorId] of Object.values(links)) {
			await db.execute(sql`
				INSERT INTO update_post_subprocessor (post_id, subprocessor_id)
				VALUES (${postId}, ${subprocessorId})
			`);
		}

		await migrate(db, { migrationsFolder: './drizzle' });

		const rows = (await db.execute(sql`
			SELECT p.slug, l.direction
			FROM update_post_subprocessor l JOIN update_post p ON p.id = l.post_id
		`)) as unknown as { slug: string; direction: string }[];
		expect(Object.fromEntries(rows.map((row) => [row.slug, row.direction]))).toEqual({
			'after-end': 'removed',
			'at-end': 'removed',
			between: 'added',
			ahead: 'added',
			'draft-after': 'removed',
			'draft-before': 'added'
		});

		// Every link has one now, and nothing but the two words is accepted.
		await expect(
			db.execute(sql`
				UPDATE update_post_subprocessor SET direction = 'changed'
				WHERE post_id = ${links.between[0]!}
			`)
		).rejects.toThrow();
	});
});
