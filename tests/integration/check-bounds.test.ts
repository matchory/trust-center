import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { inArray } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { subprocessor, subprocessorTranslation } from '../../src/lib/server/db/schema';
import { findOverBounds } from '../../tools/check-bounds.js';

type Finding = { table: string; row: string; column: string; length: number; bound: number };

let db: Db;
let close: () => Promise<void>;
let client: postgres.Sql;
const subprocessors: string[] = [];

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	client = postgres(url, { max: 1, onnotice: () => {} });
});

afterAll(async () => {
	if (subprocessors.length > 0) {
		await db.delete(subprocessor).where(inArray(subprocessor.id, subprocessors));
	}
	await client.end();
	await close();
});

async function seed(name: string): Promise<string> {
	const [row] = await db
		.insert(subprocessor)
		.values({
			slug: `bounds-${randomUUID().slice(0, 8)}`,
			name,
			legalEntity: 'Example GmbH',
			country: 'DE',
			region: 'Frankfurt'
		})
		.returning({ id: subprocessor.id });
	subprocessors.push(row!.id);
	return row!.id;
}

describe('tools/check-bounds.js', () => {
	it('finds a stored value past its bound, counted as the operations count it, and nothing else', async () => {
		const tooLong = await seed('x'.repeat(201));
		const atBound = await seed('x'.repeat(200));
		// 101 characters outside the BMP: 101 code points, 202 UTF-16 units,
		// which is what zod's `.max(200)` counts.
		const astral = await seed('\u{1F600}'.repeat(101));
		await db.insert(subprocessorTranslation).values({
			subprocessorId: atBound,
			locale: 'de',
			purpose: 'p'.repeat(20_001),
			dataCategories: 'Kontaktdaten'
		});

		// Every check's query runs, so a table or a column named wrong fails here.
		const findings = ((await findOverBounds(client)) as Finding[]).filter((finding) =>
			[tooLong, atBound, astral].some((id) => finding.row.startsWith(id))
		);

		expect(findings).toEqual(
			expect.arrayContaining([
				{ table: 'subprocessor', row: tooLong, column: 'name', length: 201, bound: 200 },
				{ table: 'subprocessor', row: astral, column: 'name', length: 202, bound: 200 },
				{
					table: 'subprocessor_translation',
					row: `${atBound} (de)`,
					column: 'purpose',
					length: 20_001,
					bound: 20_000
				}
			])
		);
		expect(findings).toHaveLength(3);
	});

	it('as a command, prints the row and never the value, and exits 1', async () => {
		const id = await seed(`secret-${'y'.repeat(200)}`);

		const run = promisify(execFile)('node', ['tools/check-bounds.js'], {
			env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }
		});
		const failure = (await run.then(
			() => null,
			(error: unknown) => error
		)) as { code: number; stdout: string } | null;

		expect(failure?.code).toBe(1);
		expect(failure!.stdout).toContain(`subprocessor\t${id}\tname\t207\t200`);
		expect(failure!.stdout).not.toContain('secret-');
	});
});
