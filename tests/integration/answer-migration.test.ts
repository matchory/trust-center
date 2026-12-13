import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { slugFrom } from '../../src/lib/server/slug';

/**
 * The migration that turns the FAQ into the answer library, against answers
 * written before it: `visibility` becomes `published` and `tier` without
 * anything becoming more visible, and each distinct `category` string becomes
 * one translatable category, named in every compiled locale as it read before.
 *
 * In a database of its own, migrated to the migration before (the real 0048
 * shape, not a copy of it), seeded, then migrated the rest of the way through
 * the same migrator boot uses.
 */
const BEFORE = '0048_big_expediter';

let admin: postgres.Sql;
let name: string;
let db: Db;
let close: () => Promise<void>;
let folder: string;

type Seed = { slug: string; category: string; visibility: 'public' | 'internal' };

const SEED: Seed[] = [
	{ slug: 'pen-tests', category: 'Security', visibility: 'public' },
	{ slug: 'encryption', category: 'Security', visibility: 'internal' },
	{ slug: 'models', category: 'AI', visibility: 'public' },
	{ slug: 'dpa', category: 'Data protection', visibility: 'internal' },
	// Two spellings of one slug, and one with nothing a slug can hold.
	{ slug: 'retention', category: 'Data-Protection', visibility: 'public' },
	{ slug: 'sizes', category: 'Größe & Maße', visibility: 'internal' },
	{ slug: 'odd', category: '***', visibility: 'internal' }
];

/** A distinct past edit per row, so a backfill from the wrong row or from now() shows. */
const lastEdited = (position: number) => `2025-0${position + 1}-15T10:00:00Z`;

beforeAll(async () => {
	const shared = process.env.TEST_DATABASE_URL;
	if (!shared) throw new Error('TEST_DATABASE_URL not set by global setup');

	admin = postgres(shared, { max: 1 });
	name = `answer_library_${randomBytes(6).toString('hex')}`;
	await admin.unsafe(`CREATE DATABASE "${name}"`);
	const target = new URL(shared);
	target.pathname = `/${name}`;
	({ db, close } = createDb(target.toString()));

	// The migrations folder cut off after BEFORE: the journal is what the
	// migrator reads, so a journal that ends there is a folder that ends there.
	folder = await mkdtemp(join(tmpdir(), 'answer-library-'));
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

	for (const [position, row] of SEED.entries()) {
		await db.execute(sql`
			INSERT INTO answer (slug, category, visibility, position, updated_at)
			VALUES (${row.slug}, ${row.category}, ${row.visibility}, ${position}, ${lastEdited(position)})
		`);
	}

	await migrate(db, { migrationsFolder: './drizzle' });
});

afterAll(async () => {
	await close();
	await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
	await admin.end();
	await rm(folder, { recursive: true, force: true });
});

type Migrated = {
	slug: string;
	published: boolean;
	tier: string;
	category_id: string;
	category_slug: string;
	de: string | null;
	en: string | null;
};

async function migrated(): Promise<Map<string, Migrated>> {
	const rows = (await db.execute(sql`
		SELECT a.slug, a.published, a.tier, a.category_id, c.slug AS category_slug,
			(SELECT name FROM answer_category_translation t
				WHERE t.category_id = c.id AND t.locale = 'de') AS de,
			(SELECT name FROM answer_category_translation t
				WHERE t.category_id = c.id AND t.locale = 'en') AS en
		FROM answer a
		JOIN answer_category c ON c.id = a.category_id
	`)) as unknown as Migrated[];
	return new Map(rows.map((row) => [row.slug, row]));
}

describe('the answer library migration', () => {
	it('migrates visibility and categories without widening', async () => {
		const rows = await migrated();
		expect(rows.size).toBe(SEED.length);

		for (const seed of SEED) {
			const row = rows.get(seed.slug)!;
			expect(
				{ published: row.published, tier: row.tier },
				`${seed.slug} was ${seed.visibility}`
			).toEqual(
				seed.visibility === 'public'
					? { published: true, tier: 'public' }
					: { published: false, tier: 'request' }
			);
			// Named exactly as before in both compiled locales, so every reader
			// keeps the heading they had.
			expect({ de: row.de, en: row.en }).toEqual({ de: seed.category, en: seed.category });
		}

		expect(rows.get('pen-tests')!.category_id).toBe(rows.get('encryption')!.category_id);
		expect(rows.get('models')!.category_id).not.toBe(rows.get('pen-tests')!.category_id);

		const [count] = (await db.execute(
			sql`SELECT count(*)::int AS n FROM answer_category`
		)) as unknown as { n: number }[];
		expect(count!.n).toBe(new Set(SEED.map((seed) => seed.category)).size);

		const columns = (await db.execute(sql`
			SELECT column_name FROM information_schema.columns
			WHERE table_name = 'answer' AND column_name IN ('visibility', 'category')
		`)) as unknown as unknown[];
		expect(columns).toHaveLength(0);
	});

	it('gives categories unique slugs shaped as slugFrom shapes them', async () => {
		const rows = await migrated();
		const slugOf = (answerSlug: string) => rows.get(answerSlug)!.category_slug;

		expect(slugOf('dpa')).toBe('data-protection');
		expect(slugOf('retention')).toBe('data-protection-2');
		expect(slugOf('sizes')).toBe(slugFrom('Größe & Maße'));
		expect(slugOf('sizes')).toBe('grosse-masse');
		expect(slugOf('pen-tests')).toBe('security');
		expect(slugOf('models')).toBe('ai');
		// Nothing in `***` can be part of an address; it still needs one.
		expect(slugOf('odd')).toBe('category');

		const slugs = (await db.execute(sql`SELECT slug FROM answer_category`)) as unknown as {
			slug: string;
		}[];
		expect(new Set(slugs.map((row) => row.slug)).size).toBe(slugs.length);
	});

	it("dates each answer's content and text from its last edit, not from the upgrade", async () => {
		// Read as text: db.execute applies no type parsers (CLAUDE.md).
		const rows = (await db.execute(sql`
			SELECT slug, content_changed_at = updated_at AS same,
				text_changed_at = updated_at AS "textSame",
				to_char(content_changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at,
				to_char(text_changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "textAt"
			FROM answer
		`)) as unknown as { slug: string; same: boolean; textSame: boolean; at: string; textAt: string }[];
		expect(rows).toHaveLength(SEED.length);
		for (const row of rows) {
			const position = SEED.findIndex((seed) => seed.slug === row.slug);
			expect(row).toEqual({
				slug: row.slug,
				same: true,
				textSame: true,
				at: lastEdited(position),
				textAt: lastEdited(position)
			});
		}
	});

	it('keeps the order the portal grouped by', async () => {
		const rows = (await db.execute(sql`
			SELECT t.name FROM answer_category c
			JOIN answer_category_translation t ON t.category_id = c.id AND t.locale = 'en'
			ORDER BY c.position, c.slug
		`)) as unknown as { name: string }[];
		const before = (await db.execute(sql`
			SELECT name FROM (VALUES ${sql.join(
				[...new Set(SEED.map((seed) => seed.category))].map((category) => sql`(${category})`),
				sql`, `
			)}) AS v(name) ORDER BY name
		`)) as unknown as { name: string }[];
		expect(rows.map((row) => row.name)).toEqual(before.map((row) => row.name));
	});
});
