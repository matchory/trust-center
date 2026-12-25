import { randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, isNull, or, gt, sql, type SQL } from 'drizzle-orm';
import type { JWK } from 'jose';
import type { Scope } from '../../scopes';
import { CLIENT_SECRET_PREFIX, newSecret, tokenDigest } from '../crypto/token';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import {
	label,
	servicePrincipal,
	servicePrincipalCredential,
	servicePrincipalLabel
} from '../db/schema';
import { toLf } from '../http/read-form';
import type { CredentialKind } from '../db/schema/service-principals';
import type { PrincipalAlg } from './keys';

export const LIVE_CREDENTIAL_LIMIT = 2;

export const BEARER_SECRET_PREFIX = 'tcb_';

const staffActor = (id: string) => ({ type: 'staff' as const, id });

export const liveCredential = (at: Date | SQL = sql`now()`) =>
	and(
		isNull(servicePrincipalCredential.revokedAt),
		or(isNull(servicePrincipalCredential.expiresAt), gt(servicePrincipalCredential.expiresAt, at))
	);

export async function createPrincipal(
	db: Db,
	input: {
		name: string;
		description: string;
		scopes: Scope[];
		labelIds: string[];
		byStaffId: string;
	}
): Promise<{ id: string; clientId: string }> {
	const clientId = 'tcp_' + randomBytes(16).toString('base64url');

	return db.transaction(async (tx) => {
		const [row] = await tx
			.insert(servicePrincipal)
			.values({
				clientId,
				name: input.name,
				description: input.description,
				scopes: input.scopes,
				createdByStaffId: input.byStaffId
			})
			.returning({ id: servicePrincipal.id });

		const labelIds = await setLabels(tx as unknown as Db, row!.id, input.labelIds);

		await recordEvent(tx, {
			action: 'service_principal.created',
			actor: staffActor(input.byStaffId),
			subjectType: 'service_principal',
			subjectId: row!.id,
			meta: { name: input.name, scopes: input.scopes, labelIds }
		});

		return { id: row!.id, clientId };
	});
}

export async function updatePrincipal(
	db: Db,
	input: {
		id: string;
		expectedUpdatedAt: string;
		name: string;
		description: string;
		scopes: Scope[];
		labelIds: string[];
		byStaffId: string;
	}
): Promise<'saved' | 'missing' | 'stale'> {
	return db.transaction(async (tx) => {
		const [current] = await tx
			.select({
				name: servicePrincipal.name,
				description: servicePrincipal.description,
				scopes: servicePrincipal.scopes,
				updatedAt: servicePrincipal.updatedAt
			})
			.from(servicePrincipal)
			.where(eq(servicePrincipal.id, input.id))
			.for('update');
		if (!current) return 'missing';
		if (current.updatedAt.toISOString() !== input.expectedUpdatedAt) return 'stale';

		// The log is append-only, so a save that changes nothing writes no event.
		const sameScopes =
			current.scopes.length === new Set(input.scopes).size &&
			input.scopes.every((scope) => current.scopes.includes(scope));
		const labels = await principalLabelIds(tx as unknown as Db, input.id);
		const sameLabels =
			labels.length === new Set(input.labelIds).size &&
			input.labelIds.every((id) => labels.includes(id));
		if (
			current.name === input.name &&
			toLf(current.description) === toLf(input.description) &&
			sameScopes &&
			sameLabels
		) {
			return 'saved';
		}

		await tx
			.update(servicePrincipal)
			.set({
				name: input.name,
				description: input.description,
				scopes: input.scopes,
				updatedAt: new Date()
			})
			.where(eq(servicePrincipal.id, input.id));

		const labelIds = sameLabels
			? labels
			: await setLabels(tx as unknown as Db, input.id, input.labelIds);

		await recordEvent(tx, {
			action: 'service_principal.updated',
			actor: staffActor(input.byStaffId),
			subjectType: 'service_principal',
			subjectId: input.id,
			meta: {
				name: input.name,
				scopes: input.scopes,
				previousScopes: current.scopes,
				labelIds
			}
		});

		return 'saved';
	});
}

export async function setPrincipalDisabled(
	db: Db,
	input: { id: string; disabled: boolean; byStaffId: string }
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const [current] = await tx
			.select({ disabledAt: servicePrincipal.disabledAt })
			.from(servicePrincipal)
			.where(eq(servicePrincipal.id, input.id))
			.for('update');
		if (!current) return false;

		if ((current.disabledAt !== null) === input.disabled) return true;

		await tx
			.update(servicePrincipal)
			.set({ disabledAt: input.disabled ? new Date() : null, updatedAt: new Date() })
			.where(eq(servicePrincipal.id, input.id));

		await recordEvent(tx, {
			action: input.disabled ? 'service_principal.disabled' : 'service_principal.enabled',
			actor: staffActor(input.byStaffId),
			subjectType: 'service_principal',
			subjectId: input.id
		});

		return true;
	});
}

type Added = { credentialId: string } | 'limit' | null;

/** The principal is locked before the count, or two adds could both pass the limit. */
async function addCredential(
	db: Db,
	input: {
		principalId: string;
		kind: CredentialKind;
		values: Partial<typeof servicePrincipalCredential.$inferInsert>;
		expiresAt: Date | null;
		byStaffId: string;
	}
): Promise<Added> {
	return db.transaction(async (tx) => {
		const [principal] = await tx
			.select({ disabledAt: servicePrincipal.disabledAt })
			.from(servicePrincipal)
			.where(eq(servicePrincipal.id, input.principalId))
			.for('update');
		if (!principal || principal.disabledAt) return null;

		const [{ count }] = (await tx
			.select({ count: sql<number>`count(*)::int` })
			.from(servicePrincipalCredential)
			.where(
				and(eq(servicePrincipalCredential.principalId, input.principalId), liveCredential())
			)) as [{ count: number }];
		if (count >= LIVE_CREDENTIAL_LIMIT) return 'limit';

		const [row] = await tx
			.insert(servicePrincipalCredential)
			.values({
				...input.values,
				principalId: input.principalId,
				kind: input.kind,
				expiresAt: input.expiresAt,
				createdByStaffId: input.byStaffId
			})
			.returning({ id: servicePrincipalCredential.id });

		await recordEvent(tx, {
			action: 'service_principal.credential_added',
			actor: staffActor(input.byStaffId),
			subjectType: 'service_principal',
			subjectId: input.principalId,
			meta: {
				credentialId: row!.id,
				kind: input.kind,
				expiresAt: input.expiresAt?.toISOString() ?? null
			}
		});

		return { credentialId: row!.id };
	});
}

export async function addSecretCredential(
	db: Db,
	input: {
		principalId: string;
		expiresAt: Date | null;
		byStaffId: string;
		kind?: 'secret' | 'bearer';
	}
): Promise<{ credentialId: string; secret: string } | 'limit' | null> {
	const kind = input.kind ?? 'secret';
	const secret = newSecret(kind === 'bearer' ? BEARER_SECRET_PREFIX : CLIENT_SECRET_PREFIX);
	const added = await addCredential(db, {
		...input,
		kind,
		values: { secretHash: tokenDigest(secret) }
	});

	return typeof added === 'object' && added !== null ? { ...added, secret } : added;
}

export async function addKeyCredential(
	db: Db,
	input: {
		principalId: string;
		jwk: JWK;
		alg: PrincipalAlg;
		expiresAt: Date | null;
		byStaffId: string;
	}
): Promise<{ credentialId: string } | 'limit' | null> {
	return addCredential(db, {
		principalId: input.principalId,
		expiresAt: input.expiresAt,
		byStaffId: input.byStaffId,
		kind: 'key',
		values: { publicJwk: input.jwk, alg: input.alg }
	});
}

export async function revokeCredential(
	db: Db,
	input: { principalId: string; credentialId: string; byStaffId: string }
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const [current] = await tx
			.select({ revokedAt: servicePrincipalCredential.revokedAt })
			.from(servicePrincipalCredential)
			.where(
				and(
					eq(servicePrincipalCredential.id, input.credentialId),
					eq(servicePrincipalCredential.principalId, input.principalId)
				)
			)
			.for('update');
		if (!current) return false;
		if (current.revokedAt) return true;

		await tx
			.update(servicePrincipalCredential)
			.set({ revokedAt: new Date() })
			.where(eq(servicePrincipalCredential.id, input.credentialId));

		await recordEvent(tx, {
			action: 'service_principal.credential_revoked',
			actor: staffActor(input.byStaffId),
			subjectType: 'service_principal',
			subjectId: input.principalId,
			meta: { credentialId: input.credentialId }
		});

		return true;
	});
}

// Named columns, so a grown `select()` cannot bring the digest to a page.
const credentialColumns = {
	id: servicePrincipalCredential.id,
	principalId: servicePrincipalCredential.principalId,
	kind: servicePrincipalCredential.kind,
	alg: servicePrincipalCredential.alg,
	createdAt: servicePrincipalCredential.createdAt,
	expiresAt: servicePrincipalCredential.expiresAt,
	revokedAt: servicePrincipalCredential.revokedAt,
	lastUsedAt: servicePrincipalCredential.lastUsedAt
};

async function withCredentials(db: Db, principals: (typeof servicePrincipal.$inferSelect)[]) {
	if (principals.length === 0) return [];

	const credentials = await db
		.select(credentialColumns)
		.from(servicePrincipalCredential)
		.where(
			inArray(
				servicePrincipalCredential.principalId,
				principals.map((principal) => principal.id)
			)
		)
		.orderBy(desc(servicePrincipalCredential.createdAt));

	return principals.map((principal) => ({
		...principal,
		credentials: credentials.filter((credential) => credential.principalId === principal.id)
	}));
}

export async function listPrincipals(db: Db) {
	return withCredentials(
		db,
		await db.select().from(servicePrincipal).orderBy(desc(servicePrincipal.createdAt))
	);
}

export async function getPrincipal(db: Db, id: string) {
	const [principal] = await db.select().from(servicePrincipal).where(eq(servicePrincipal.id, id));
	if (!principal) return null;

	const [labelIds, [withOwn]] = await Promise.all([
		principalLabelIds(db, id),
		withCredentials(db, [principal])
	]);
	return { ...withOwn!, labelIds };
}

export async function principalLabelIds(db: Db, principalId: string): Promise<string[]> {
	const rows = await db
		.select({ labelId: servicePrincipalLabel.labelId })
		.from(servicePrincipalLabel)
		.where(eq(servicePrincipalLabel.principalId, principalId));

	return rows.map((row) => row.labelId);
}

/** A label deleted since the form was rendered would fail the foreign key. */
async function setLabels(db: Db, principalId: string, labelIds: string[]): Promise<string[]> {
	await db.delete(servicePrincipalLabel).where(eq(servicePrincipalLabel.principalId, principalId));
	if (labelIds.length === 0) return [];

	const existing = await db
		.select({ labelId: label.id })
		.from(label)
		.where(inArray(label.id, labelIds))
		.for('key share');
	if (existing.length === 0) return [];
	await db
		.insert(servicePrincipalLabel)
		.values(existing.map(({ labelId }) => ({ principalId, labelId })));
	return existing.map(({ labelId }) => labelId);
}
