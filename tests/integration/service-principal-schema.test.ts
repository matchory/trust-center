import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import { rejectionCause } from '../helpers/db';
import { seedDocument, seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;

beforeAll(() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
});

afterAll(async () => {
	await close();
});

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const ROLLBACK = Symbol('rollback');

/**
 * Every case inserts raw rows and rolls them back, so no file leaves a row for
 * the next to find. A refused statement aborts its transaction, so each refusal
 * runs in a savepoint (`tx.transaction`) and the case carries on afterwards.
 */
async function rolledBack(body: (tx: Tx) => Promise<void>): Promise<void> {
	try {
		await db.transaction(async (tx) => {
			await body(tx);
			throw ROLLBACK;
		});
	} catch (error) {
		if (error !== ROLLBACK) throw error;
	}
}

async function refused(tx: Tx, statement: ReturnType<typeof sql>): Promise<string> {
	return rejectionCause(tx.transaction((inner) => inner.execute(statement)));
}

async function principal(tx: Tx, staffId: string, scopes = '{content:read}'): Promise<string> {
	const rows = await tx.execute<{ id: string }>(sql`
		INSERT INTO service_principal (client_id, name, scopes, created_by_staff_id)
		VALUES (${`tcp_${crypto.randomUUID()}`}, 'Test', ${scopes}::text[], ${staffId})
		RETURNING id
	`);
	return rows[0]!.id;
}

describe('service principal schema', () => {
	it('refuses a scope outside the known set, and accepts none at all', async () => {
		await rolledBack(async (tx) => {
			const staffId = await seedStaff(tx as unknown as Db);

			expect(
				await refused(
					tx,
					sql`INSERT INTO service_principal (client_id, name, scopes, created_by_staff_id)
						VALUES ('tcp_bad', 'Bad', '{content:read,settings:write}', ${staffId})`
				)
			).toMatch(/service_principal_scopes_check/);

			await principal(tx, staffId, '{}');
		});
	});

	it('holds a credential to the columns of its kind', async () => {
		await rolledBack(async (tx) => {
			const staffId = await seedStaff(tx as unknown as Db);
			const principalId = await principal(tx, staffId);

			expect(
				await refused(
					tx,
					sql`INSERT INTO service_principal_credential
						(principal_id, kind, secret_hash, public_jwk, created_by_staff_id)
						VALUES (${principalId}, 'secret', 'abc', '{"kty":"OKP"}'::jsonb, ${staffId})`
				)
			).toMatch(/service_principal_credential_shape_check/);

			expect(
				await refused(
					tx,
					sql`INSERT INTO service_principal_credential
						(principal_id, kind, public_jwk, created_by_staff_id)
						VALUES (${principalId}, 'key', '{"kty":"OKP"}'::jsonb, ${staffId})`
				)
			).toMatch(/service_principal_credential_shape_check/);

			await tx.execute(sql`
				INSERT INTO service_principal_credential (principal_id, kind, secret_hash, created_by_staff_id)
				VALUES (${principalId}, 'secret', 'abc', ${staffId})
			`);
			await tx.execute(sql`
				INSERT INTO service_principal_credential
					(principal_id, kind, public_jwk, alg, created_by_staff_id)
				VALUES (${principalId}, 'key', '{"kty":"OKP"}'::jsonb, 'EdDSA', ${staffId})
			`);
		});
	});

	it('refuses a document file uploaded by both a person and a principal', async () => {
		await rolledBack(async (tx) => {
			const staffId = await seedStaff(tx as unknown as Db);
			const principalId = await principal(tx, staffId);
			const documentId = await seedDocument(tx as unknown as Db, {
				slug: `sp-${crypto.randomUUID()}`,
				tier: 'public'
			});

			const columns = sql`document_id, locale, version, storage_key, sha256, size_bytes,
				filename, content_type`;
			const values = sql`${documentId}, 'en', 1, ${`k-${crypto.randomUUID()}`}, 'x', 1, 'a.pdf',
				'application/pdf'`;

			expect(
				await refused(
					tx,
					sql`INSERT INTO document_file (${columns}, uploaded_by_staff_id, uploaded_by_service_principal_id)
						VALUES (${values}, ${staffId}, ${principalId})`
				)
			).toMatch(/document_file_uploader_check/);

			await tx.execute(sql`INSERT INTO document_file (${columns}) VALUES (${values})`);
		});
	});

	it('accepts the service source on variants and outcomes', async () => {
		await rolledBack(async (tx) => {
			const staffId = await seedStaff(tx as unknown as Db);
			const principalId = await principal(tx, staffId);
			const [category] = await tx.execute<{ id: string }>(
				sql`INSERT INTO answer_category (slug) VALUES (${`c-${crypto.randomUUID()}`}) RETURNING id`
			);
			const [answer] = await tx.execute<{ id: string }>(
				sql`INSERT INTO answer (slug, category_id)
					VALUES (${`a-${crypto.randomUUID()}`}, ${category!.id}) RETURNING id`
			);

			await tx.execute(sql`
				INSERT INTO answer_variant (answer_id, locale, question, normalized, source)
				VALUES (${answer!.id}, 'en', 'Q?', 'q', 'service')
			`);
			await tx.execute(sql`
				INSERT INTO answer_outcome
					(answer_id, locale, question, normalized, outcome, source, service_principal_id)
				VALUES (${answer!.id}, 'en', 'Q?', 'q', 'accepted', 'service', ${principalId})
			`);

			expect(
				await refused(
					tx,
					sql`INSERT INTO answer_outcome
						(answer_id, locale, question, normalized, outcome, source, staff_user_id, service_principal_id)
						VALUES (${answer!.id}, 'en', 'Q?', 'q', 'accepted', 'service', ${staffId}, ${principalId})`
				)
			).toMatch(/answer_outcome_actor_check/);
		});
	});

	it('records a credential on an audit event, and keeps it immutable', async () => {
		await rolledBack(async (tx) => {
			const credentialId = crypto.randomUUID();
			const rows = await tx.execute<{ id: string }>(sql`
				INSERT INTO audit_event (actor_type, actor_id, action, actor_credential_id)
				VALUES ('service', ${`tcp_${crypto.randomUUID()}`}, 'schema.test', ${credentialId})
				RETURNING id
			`);

			expect(
				await refused(
					tx,
					sql`UPDATE audit_event SET actor_credential_id = ${crypto.randomUUID()}
						WHERE id = ${rows[0]!.id}`
				)
			).toMatch(/append-only/);
		});
	});

	it('refuses to delete a principal a token names', async () => {
		await rolledBack(async (tx) => {
			const staffId = await seedStaff(tx as unknown as Db);
			const principalId = await principal(tx, staffId);
			const [credential] = await tx.execute<{ id: string }>(sql`
				INSERT INTO service_principal_credential (principal_id, kind, secret_hash, created_by_staff_id)
				VALUES (${principalId}, 'secret', 'abc', ${staffId})
				RETURNING id
			`);
			await tx.execute(sql`
				INSERT INTO service_principal_token
					(credential_id, principal_id, token_hash, scopes, resource, expires_at)
				VALUES (${credential!.id}, ${principalId}, 'h', '{content:read}', 'https://x/api/v2',
					now() + interval '15 minutes')
			`);

			const cause = await rejectionCause(
				tx.transaction((inner) =>
					inner.execute(sql`DELETE FROM service_principal WHERE id = ${principalId}`)
				)
			);
			expect(cause).toMatch(/foreign key/);
		});
	});
});
