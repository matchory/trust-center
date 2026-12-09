import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweepStaleE2eDatabases } from '../setup/e2e-db';

// The sweep runs against the dev Postgres other sessions share, so what is
// under test is mostly what it leaves alone. Databases are created in this
// suite's Testcontainers Postgres, never the dev one.
let admin: postgres.Sql;
const created: string[] = [];

beforeAll(() => {
	admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
});

afterAll(async () => {
	for (const name of created) await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
	await admin.end();
});

async function createDatabase(prefix: string): Promise<string> {
	const name = `${prefix}${randomBytes(6).toString('hex')}`;
	await admin.unsafe(`CREATE DATABASE "${name}"`);
	created.push(name);
	return name;
}

async function exists(name: string): Promise<boolean> {
	const rows = await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`;
	return rows.length > 0;
}

describe('sweepStaleE2eDatabases', () => {
	it('leaves a freshly provisioned database alone, though nothing is connected to it', async () => {
		// The window between provisioning and the server opening its pool.
		const name = await createDatabase('trustcenter_e2e_');

		const dropped = await sweepStaleE2eDatabases(admin);

		expect(dropped).not.toContain(name);
		expect(await exists(name)).toBe(true);
	});

	it('drops an e2e database older than the threshold with no connections', async () => {
		const name = await createDatabase('trustcenter_e2e_');

		const dropped = await sweepStaleE2eDatabases(admin, 0);

		expect(dropped).toContain(name);
		expect(await exists(name)).toBe(false);
	});

	it('leaves an old e2e database alone while anything is connected to it', async () => {
		const name = await createDatabase('trustcenter_e2e_');
		const url = new URL(process.env.TEST_DATABASE_URL!);
		url.pathname = `/${name}`;
		const live = postgres(url.toString(), { max: 1 });
		try {
			await live`SELECT 1`;

			const dropped = await sweepStaleE2eDatabases(admin, 0);

			expect(dropped).not.toContain(name);
			expect(await exists(name)).toBe(true);
		} finally {
			await live.end();
		}
	});

	it('leaves a database without the e2e prefix alone', async () => {
		// `_` is a LIKE wildcard; a pattern match would take this one too.
		const name = await createDatabase('trustcenterXe2eX');

		const dropped = await sweepStaleE2eDatabases(admin, 0);

		expect(dropped).not.toContain(name);
		expect(await exists(name)).toBe(true);
	});
});
