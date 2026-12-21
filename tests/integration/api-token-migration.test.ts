import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { asc, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { recordEvent, queryEvents } from '../../src/lib/server/audit';
import { resolveAuditNames } from '../../src/lib/server/audit/subject-names';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	domainLabel,
	servicePrincipal,
	servicePrincipalCredential,
	servicePrincipalLabel,
	servicePrincipalRead
} from '../../src/lib/server/db/schema';
import { seedStaff } from '../setup/fixtures';

/**
 * The migration that turns API tokens into API clients (#163), against tokens
 * written before it, in a database of its own: what an integration reported and
 * read must still name it, and no old secret may open anything.
 */
const BEFORE = '0053_scim_secret';

let admin: postgres.Sql;
let name: string;
let db: Db;
let close: () => Promise<void>;
let folder: string;

beforeAll(async () => {
	const shared = process.env.TEST_DATABASE_URL;
	if (!shared) throw new Error('TEST_DATABASE_URL not set by global setup');

	admin = postgres(shared, { max: 1 });
	name = `api_tokens_${randomBytes(6).toString('hex')}`;
	await admin.unsafe(`CREATE DATABASE "${name}"`);
	const target = new URL(shared);
	target.pathname = `/${name}`;
	({ db, close } = createDb(target.toString()));

	folder = await mkdtemp(join(tmpdir(), 'api-tokens-'));
	await cp('./drizzle', folder, { recursive: true });
	const journalPath = join(folder, 'meta', '_journal.json');
	const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
		entries: { tag: string }[];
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

it('keeps every token as a client of the same id, with what it reported and read', async () => {
	const staffId = await seedStaff(db);
	const token = async (
		tokenName: string,
		capabilities: string,
		expiresAt: string | null,
		revokedAt: string | null
	) => {
		const [row] = (await db.execute(sql`
			INSERT INTO api_token (name, lookup, token_hash, capabilities, created_by, expires_at, revoked_at)
			VALUES (${tokenName}, ${randomUUID()}, ${'a'.repeat(64)}, ${capabilities}::text[], ${staffId},
				${expiresAt}::timestamptz, ${revokedAt}::timestamptz)
			RETURNING id
		`)) as unknown as { id: string }[];
		return row!.id;
	};
	const crm = await token('1-crm', '{facts:write,scim:write}', '2099-01-01', null);
	const siem = await token('2-siem', '{activity:read}', null, null);
	const revoked = await token('3-revoked', '{activity:read}', null, '2026-01-02');
	const expired = await token('4-expired', '{activity:read}', '2026-01-03', null);
	const scim = await token('5-scim', '{scim:write}', null, null);

	const [customer] = (await db.execute(
		sql`INSERT INTO label (key) VALUES ('customer') RETURNING id`
	)) as unknown as { id: string }[];
	await db.execute(
		sql`INSERT INTO api_token_label (token_id, label_id) VALUES (${crm}, ${customer!.id})`
	);
	await db.execute(sql`
		INSERT INTO domain_label (pattern, label_id, asserted_by)
		VALUES ('acme.example', ${customer!.id}, ${crm})
	`);
	await db.execute(sql`
		INSERT INTO api_token_read (token_id, day, count, first_seq, last_seq)
		VALUES (${siem}, '2026-02-01', 3, 10, 20)
	`);
	await recordEvent(db, {
		action: 'api.fact.asserted',
		actor: { type: 'api-token', id: crm },
		subjectType: 'label',
		subjectId: customer!.id,
		meta: { pattern: 'acme.example', label: 'customer' }
	});

	await migrate(db, { migrationsFolder: './drizzle' });

	const clients = await db.select().from(servicePrincipal).orderBy(asc(servicePrincipal.name));
	expect(
		clients.map(({ id, scopes, disabledAt }) => ({ id, scopes, disabled: disabledAt !== null }))
	).toEqual([
		{ id: crm, scopes: ['facts:write'], disabled: false },
		{ id: siem, scopes: ['activity:read'], disabled: false },
		{ id: revoked, scopes: ['activity:read'], disabled: true },
		{ id: expired, scopes: ['activity:read'], disabled: true },
		{ id: scim, scopes: [], disabled: true }
	]);
	expect(new Set(clients.map((client) => client.clientId)).size).toBe(5);

	// The old credential is a record and no way in: revoked, with no digest kept.
	const credentials = await db.select().from(servicePrincipalCredential);
	expect(credentials).toHaveLength(5);
	for (const credential of credentials) {
		expect(credential.revokedAt).not.toBeNull();
		expect(credential.secretHash).toBe(`api_token:${credential.principalId}`);
	}
	expect(credentials.find((row) => row.principalId === crm)?.expiresAt?.toISOString()).toBe(
		'2099-01-01T00:00:00.000Z'
	);

	expect(await db.select().from(servicePrincipalLabel)).toEqual([
		{ principalId: crm, labelId: customer!.id }
	]);
	const [fact] = await db.select().from(domainLabel).where(eq(domainLabel.assertedBy, crm));
	expect(fact?.pattern).toBe('acme.example');
	expect(await db.select().from(servicePrincipalRead)).toEqual([
		{ principalId: siem, day: '2026-02-01', count: 3, firstSeq: 10n, lastSeq: 20n }
	]);

	// The log is not rewritten, and its old actor still resolves to a name.
	const [event] = await queryEvents(db, { action: 'api.fact.asserted' });
	expect(event).toMatchObject({ actorType: 'api-token', actorId: crm });
	expect(await resolveAuditNames(db, [event!])).toMatchObject({
		[`api_token:${crm}`]: { label: '1-crm' }
	});
});
