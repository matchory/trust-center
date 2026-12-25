import { eq, inArray } from 'drizzle-orm';
import { exportJWK, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/lib/server/db';
import {
	auditEvent,
	servicePrincipal,
	servicePrincipalCredential,
	servicePrincipalToken
} from '../../src/lib/server/db/schema';
import {
	addKeyCredential,
	addSecretCredential,
	createPrincipal,
	getPrincipal,
	listPrincipals,
	revokeCredential,
	setPrincipalDisabled,
	updatePrincipal
} from '../../src/lib/server/service-principals/store';
import { seedStaff } from '../setup/fixtures';

let db: Db;
let close: () => Promise<void>;
let staff: string;
const created: string[] = [];

beforeAll(async () => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url) throw new Error('TEST_DATABASE_URL not set by global setup');
	({ db, close } = createDb(url));
	staff = await seedStaff(db);
});

afterAll(async () => {
	// Tokens, then credentials, then principals: nothing cascades.
	if (created.length > 0) {
		await db
			.delete(servicePrincipalToken)
			.where(inArray(servicePrincipalToken.principalId, created));
		await db
			.delete(servicePrincipalCredential)
			.where(inArray(servicePrincipalCredential.principalId, created));
		await db.delete(servicePrincipal).where(inArray(servicePrincipal.id, created));
	}
	await close();
});

async function make(
	scopes: ('content:read' | 'content:write' | 'content:publish')[] = ['content:read']
) {
	const { id } = await createPrincipal(db, {
		name: 'CRM sync',
		description: '',
		scopes,
		labelIds: [],
		byStaffId: staff
	});
	created.push(id);

	return id;
}

const versionOf = async (id: string) => (await getPrincipal(db, id))!.updatedAt.toISOString();

async function events(id: string, action: string) {
	const rows = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, id));

	return rows.filter((row) => row.action === action);
}

const secret = (principalId: string, expiresAt: Date | null = null) =>
	addSecretCredential(db, { principalId, expiresAt, byStaffId: staff });

describe('service principals', () => {
	it('creates a principal with a tcp_ client id and records it', async () => {
		const { id, clientId } = await createPrincipal(db, {
			name: 'Sync',
			description: 'd',
			scopes: ['content:read', 'content:write'],
			labelIds: [],
			byStaffId: staff
		});
		created.push(id);

		expect(clientId).toMatch(/^tcp_[A-Za-z0-9_-]{22}$/);
		const [event] = await events(id, 'service_principal.created');
		expect(event?.actorType).toBe('staff');
		expect(event?.actorId).toBe(staff);
		expect(event?.subjectType).toBe('service_principal');
		expect(event?.meta).toEqual({
			name: 'Sync',
			scopes: ['content:read', 'content:write'],
			labelIds: []
		});
	});

	it('refuses a third live credential, and allows one after a revocation', async () => {
		const id = await make();
		const first = (await secret(id)) as { credentialId: string; secret: string };
		expect(first.secret).toMatch(/^tcs_/);
		expect(await secret(id)).toMatchObject({ credentialId: expect.any(String) });
		expect(await secret(id)).toBe('limit');

		expect(
			await revokeCredential(db, {
				principalId: id,
				credentialId: first.credentialId,
				byStaffId: staff
			})
		).toBe(true);
		expect(await secret(id)).toMatchObject({ credentialId: expect.any(String) });

		const [added] = await events(id, 'service_principal.credential_added');
		expect(added?.meta).toMatchObject({ kind: 'secret', expiresAt: null });
	});

	it('stores the secret only as its hash', async () => {
		const id = await make();
		const result = (await secret(id)) as { credentialId: string; secret: string };
		const [row] = await db
			.select()
			.from(servicePrincipalCredential)
			.where(eq(servicePrincipalCredential.id, result.credentialId));
		expect(row?.secretHash).toMatch(/^[0-9a-f]{64}$/);
		expect(row?.secretHash).not.toContain(result.secret);
		const principal = await getPrincipal(db, id);
		expect(JSON.stringify(principal)).not.toContain(row!.secretHash!);
	});

	it('leaves exactly two live when two adds race against one', async () => {
		const id = await make();
		await secret(id);
		const results = await Promise.all([secret(id), secret(id)]);

		expect(results.filter((r) => r === 'limit')).toHaveLength(1);
		const rows = await db
			.select()
			.from(servicePrincipalCredential)
			.where(eq(servicePrincipalCredential.principalId, id));
		expect(rows).toHaveLength(2);
	});

	it('does not count an expired credential as live', async () => {
		const id = await make();
		await secret(id, new Date(Date.now() - 1000));
		await secret(id);
		expect(await secret(id)).toMatchObject({ credentialId: expect.any(String) });
	});

	it('refuses credentials for an unknown or disabled principal', async () => {
		const id = await make();
		expect(await secret('00000000-0000-4000-8000-000000000000')).toBeNull();
		await setPrincipalDisabled(db, { id, disabled: true, byStaffId: staff });
		expect(await secret(id)).toBeNull();
	});

	it('adds a key credential and records its kind', async () => {
		const id = await make();
		const { publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
		const result = await addKeyCredential(db, {
			principalId: id,
			jwk: await exportJWK(publicKey),
			alg: 'EdDSA',
			expiresAt: new Date('2030-01-01T00:00:00Z'),
			byStaffId: staff
		});
		expect(result).toMatchObject({ credentialId: expect.any(String) });
		const [added] = await events(id, 'service_principal.credential_added');
		expect(added?.meta).toMatchObject({ kind: 'key', expiresAt: '2030-01-01T00:00:00.000Z' });
	});

	it('revokes idempotently and writes one event', async () => {
		const id = await make();
		const { credentialId } = (await secret(id)) as { credentialId: string };
		const args = { principalId: id, credentialId, byStaffId: staff };
		expect(await revokeCredential(db, args)).toBe(true);
		expect(await revokeCredential(db, args)).toBe(true);
		expect(await events(id, 'service_principal.credential_revoked')).toHaveLength(1);
		expect(
			await revokeCredential(db, { ...args, credentialId: '00000000-0000-4000-8000-000000000000' })
		).toBe(false);
	});

	it('updates a principal and records the previous scopes', async () => {
		const id = await make(['content:read']);
		expect(
			await updatePrincipal(db, {
				id,
				expectedUpdatedAt: await versionOf(id),
				name: 'Renamed',
				description: 'x',
				scopes: ['content:write'],
				labelIds: [],
				byStaffId: staff
			})
		).toBe('saved');
		const [event] = await events(id, 'service_principal.updated');
		expect(event?.meta).toEqual({
			name: 'Renamed',
			scopes: ['content:write'],
			previousScopes: ['content:read'],
			labelIds: []
		});
		expect((await getPrincipal(db, id))?.name).toBe('Renamed');
	});

	it('writes nothing for a save that changes nothing, scopes in any order', async () => {
		const id = await make(['content:read', 'content:write']);
		const before = await db
			.select({ updatedAt: servicePrincipal.updatedAt })
			.from(servicePrincipal)
			.where(eq(servicePrincipal.id, id));
		expect(
			await updatePrincipal(db, {
				id,
				expectedUpdatedAt: await versionOf(id),
				name: 'CRM sync',
				description: '',
				scopes: ['content:write', 'content:read'],
				labelIds: [],
				byStaffId: staff
			})
		).toBe('saved');
		expect(await events(id, 'service_principal.updated')).toHaveLength(0);
		expect(
			await db
				.select({ updatedAt: servicePrincipal.updatedAt })
				.from(servicePrincipal)
				.where(eq(servicePrincipal.id, id))
		).toEqual(before);

		await updatePrincipal(db, {
			id,
			expectedUpdatedAt: await versionOf(id),
			name: 'CRM sync',
			description: 'nightly',
			scopes: ['content:read', 'content:write'],
			labelIds: [],
			byStaffId: staff
		});
		expect(await events(id, 'service_principal.updated')).toHaveLength(1);
	});

	it('does not count CRLF against LF in the description as a change', async () => {
		const id = await make();
		await db
			.update(servicePrincipal)
			.set({ description: 'a\r\nb' })
			.where(eq(servicePrincipal.id, id));

		await updatePrincipal(db, {
			id,
			expectedUpdatedAt: await versionOf(id),
			name: 'CRM sync',
			description: 'a\nb',
			scopes: ['content:read'],
			labelIds: [],
			byStaffId: staff
		});

		expect(await events(id, 'service_principal.updated')).toHaveLength(0);
	});

	it('reports a missing client and writes nothing for an unknown id', async () => {
		const id = '00000000-0000-4000-8000-000000000001';
		expect(
			await updatePrincipal(db, {
				id,
				expectedUpdatedAt: new Date().toISOString(),
				name: 'x',
				description: '',
				scopes: [],
				labelIds: [],
				byStaffId: staff
			})
		).toBe('missing');
		expect(await setPrincipalDisabled(db, { id, disabled: true, byStaffId: staff })).toBe(false);
		expect(await events(id, 'service_principal.updated')).toHaveLength(0);
	});

	it('writes one event when disabled twice, and one when enabled again', async () => {
		const id = await make();
		const args = { id, byStaffId: staff };
		expect(await setPrincipalDisabled(db, { ...args, disabled: true })).toBe(true);
		expect(await setPrincipalDisabled(db, { ...args, disabled: true })).toBe(true);
		expect(await events(id, 'service_principal.disabled')).toHaveLength(1);
		await setPrincipalDisabled(db, { ...args, disabled: false });
		await setPrincipalDisabled(db, { ...args, disabled: false });
		expect(await events(id, 'service_principal.enabled')).toHaveLength(1);
	});

	it('lists principals with credentials, newest first', async () => {
		const older = await make();
		const newer = await make();
		await secret(newer);
		const ids = (await listPrincipals(db)).map((p) => p.id);
		expect(ids.indexOf(newer)).toBeLessThan(ids.indexOf(older));
		const principal = await getPrincipal(db, newer);
		expect(principal?.credentials).toHaveLength(1);
		expect(principal?.credentials[0]).not.toHaveProperty('secretHash');
		expect(await getPrincipal(db, '00000000-0000-4000-8000-000000000002')).toBeNull();
	});
});
