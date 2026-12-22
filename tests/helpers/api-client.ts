import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import type { Scope } from '../../src/lib/scopes';
import type { Db } from '../../src/lib/server/db';
import {
	servicePrincipal,
	servicePrincipalCredential,
	servicePrincipalLabel,
	servicePrincipalRead,
	servicePrincipalToken
} from '../../src/lib/server/db/schema';
import {
	addSecretCredential,
	createPrincipal
} from '../../src/lib/server/service-principals/store';

export interface TestClient {
	principalId: string;
	credentialId: string;
	secret: string;
}

export async function createApiClient(
	db: Db,
	input: {
		staffId: string;
		scopes: Scope[];
		name?: string;
		labelIds?: string[];
		expiresAt?: Date | null;
	}
): Promise<TestClient> {
	const { id } = await createPrincipal(db, {
		name: input.name ?? `client-${randomUUID().slice(0, 8)}`,
		description: '',
		scopes: input.scopes,
		labelIds: input.labelIds ?? [],
		byStaffId: input.staffId
	});
	const added = await addSecretCredential(db, {
		principalId: id,
		kind: 'bearer',
		expiresAt: input.expiresAt ?? null,
		byStaffId: input.staffId
	});
	if (added === null || added === 'limit') throw new Error('the client refused its first secret');

	return { principalId: id, credentialId: added.credentialId, secret: added.secret };
}

/** Children first: nothing cascades. Facts a client reported must already be gone. */
export async function deleteApiClients(db: Db, ids: string[]): Promise<void> {
	if (ids.length === 0) return;
	await db.delete(servicePrincipalRead).where(inArray(servicePrincipalRead.principalId, ids));
	await db.delete(servicePrincipalLabel).where(inArray(servicePrincipalLabel.principalId, ids));
	await db.delete(servicePrincipalToken).where(inArray(servicePrincipalToken.principalId, ids));
	await db
		.delete(servicePrincipalCredential)
		.where(inArray(servicePrincipalCredential.principalId, ids));
	await db.delete(servicePrincipal).where(inArray(servicePrincipal.id, ids));
}
