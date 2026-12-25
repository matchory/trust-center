import {
	and,
	desc,
	eq,
	inArray,
	gt,
	isNotNull,
	isNull,
	ne,
	notExists,
	notInArray,
	or,
	sql,
	type SQL
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { AuditReason } from '../../admin/audit-subject';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import { oauthGrant, staffUser } from '../db/schema';
import type { Role } from '../ops/define';
import { rejectGrantPendingActions } from '../ops/pending';
import { lowerRole } from '../auth/roles';

export async function createGrant(
	db: Db,
	input: {
		staffId: string;
		clientId: string;
		clientHost: string;
		resource: string;
		consentedRole: Role;
		ip?: string;
	}
): Promise<string> {
	const [row] = await db
		.insert(oauthGrant)
		.values({
			staffUserId: input.staffId,
			clientId: input.clientId,
			clientHost: input.clientHost,
			resource: input.resource,
			consentedRole: input.consentedRole
		})
		.returning({ id: oauthGrant.id });
	await recordEvent(db, {
		action: 'oauth_grant.created',
		actor: { type: 'staff', id: input.staffId },
		subjectType: 'oauth_grant',
		subjectId: row!.id,
		ip: input.ip,
		meta: { clientHost: input.clientHost, resource: input.resource }
	});
	return row!.id;
}

// Only a stronger revocation takes the row over, so the person cannot allow again what an admin,
// SCIM or a refused sign-in stopped.
export async function revokeGrant(
	db: Db,
	input: {
		grantId: string;
		byStaffId: string | null;
		byScimSecretId?: string;
		reason?: AuditReason;
		throughAgent?: { ip?: string; ua?: string };
		now?: Date;
	}
): Promise<void> {
	const now = input.now ?? new Date();
	const revokedByStaffId = input.throughAgent ? null : input.byStaffId;
	await db.transaction(async (tx) => {
		// The foreign key would take this lock after the grant's, and deadlock with an exchange, SCIM
		// or a refused sign-in, which lock the person first.
		if (revokedByStaffId) {
			await tx
				.select({ id: staffUser.id })
				.from(staffUser)
				.where(eq(staffUser.id, revokedByStaffId))
				.for('key share');
		}
		const revokedReason = input.throughAgent ? 'agent' : (input.reason ?? null);
		const ended = { clientHost: oauthGrant.clientHost, resource: oauthGrant.resource };
		const [row] = await tx
			.update(oauthGrant)
			.set({ revokedAt: now, revokedByStaffId, revokedReason })
			.where(and(eq(oauthGrant.id, input.grantId), isNull(oauthGrant.revokedAt)))
			.returning(ended);
		if (row) await rejectGrantPendingActions(tx, { grantId: input.grantId, now });

		const [restamped] = row
			? []
			: await tx
					.update(oauthGrant)
					.set({ revokedByStaffId, revokedReason })
					.where(
						and(
							eq(oauthGrant.id, input.grantId),
							isNotNull(oauthGrant.revokedAt),
							isNull(oauthGrant.reallowedAt),
							sql`${revocationStrength(oauthGrant.revokedByStaffId, oauthGrant.revokedReason)} <= 2`,
							sql`${revocationStrength(sql`${revokedByStaffId}::uuid`, sql`${revokedReason}::text`)} > ${revocationStrength(oauthGrant.revokedByStaffId, oauthGrant.revokedReason)}`
						)
					)
					.returning(ended);
		const changed = row ?? restamped;
		if (!changed) return;

		await recordEvent(tx, {
			action: 'oauth_grant.revoked',
			actor: input.byStaffId
				? {
						type: 'staff',
						id: input.byStaffId,
						...(input.throughAgent && {
							via: { grantId: input.grantId, clientHost: changed.clientHost }
						})
					}
				: input.byScimSecretId
					? { type: 'scim', id: input.byScimSecretId }
					: { type: 'system', id: null },
			subjectType: 'oauth_grant',
			subjectId: input.grantId,
			ip: input.throughAgent?.ip,
			ua: input.throughAgent?.ua,
			meta: {
				clientHost: changed.clientHost,
				resource: changed.resource,
				...(input.reason !== undefined && { reason: input.reason })
			}
		});
	});
}

function revocationStrength(
	by: SQL | typeof oauthGrant.revokedByStaffId,
	reason: SQL | typeof oauthGrant.revokedReason
): SQL {
	return sql`(CASE
		WHEN ${reason} = 'agent' THEN 1
		WHEN ${by} IS NOT NULL AND ${by} = ${oauthGrant.staffUserId} THEN 2
		WHEN ${by} IS NOT NULL THEN 5
		WHEN ${reason} = 'scim_deactivated' THEN 4
		ELSE 3
	END)`;
}

// The person first, as every path that creates a grant locks: a concurrent grant is seen here or
// comes after the refusal. Grants in `id` order, as ending a registered client's locks them.
export async function revokeStaffGrants(
	db: Db,
	input: { staffId: string; reason?: AuditReason; byScimSecretId?: string; byStaffId?: string }
): Promise<void> {
	await db.transaction(async (tx) => {
		await tx
			.select({ id: staffUser.id })
			.from(staffUser)
			.where(eq(staffUser.id, input.staffId))
			.for('update');
		const live = await tx
			.select({ id: oauthGrant.id })
			.from(oauthGrant)
			.where(and(eq(oauthGrant.staffUserId, input.staffId), isNull(oauthGrant.revokedAt)))
			.orderBy(oauthGrant.id);
		for (const grant of live) {
			await revokeGrant(tx as unknown as Db, {
				grantId: grant.id,
				byStaffId: input.byStaffId ?? null,
				byScimSecretId: input.byScimSecretId,
				reason: input.reason
			});
		}
	});
}

/** For ending several people's access at once; the caller holds their staff rows. */
export async function lockStaffGrants(tx: Pick<Db, 'select'>, staffIds: string[]): Promise<void> {
	if (staffIds.length === 0) return;
	await tx
		.select({ id: oauthGrant.id })
		.from(oauthGrant)
		.where(and(inArray(oauthGrant.staffUserId, staffIds), isNull(oauthGrant.revokedAt)))
		.orderBy(oauthGrant.id)
		.for('no key update');
}

export interface GrantRow {
	id: string;
	staffUserId: string;
	staffName: string;
	clientHost: string;
	resource: string;
	issuer: string | null;
	role: Role;
	createdAt: Date;
	lastUsedAt: Date | null;
}

export async function listGrants(db: Db, input: { staffId?: string } = {}): Promise<GrantRow[]> {
	const rows = await db
		.select({
			id: oauthGrant.id,
			staffUserId: oauthGrant.staffUserId,
			staffName: staffUser.name,
			clientHost: oauthGrant.clientHost,
			resource: oauthGrant.resource,
			issuer: oauthGrant.issuer,
			consentedRole: oauthGrant.consentedRole,
			staffRole: staffUser.role,
			createdAt: oauthGrant.createdAt,
			lastUsedAt: oauthGrant.lastUsedAt
		})
		.from(oauthGrant)
		.innerJoin(staffUser, eq(staffUser.id, oauthGrant.staffUserId))
		.where(
			and(
				isNull(oauthGrant.revokedAt),
				input.staffId ? eq(oauthGrant.staffUserId, input.staffId) : undefined
			)
		)
		.orderBy(desc(oauthGrant.createdAt));
	return rows.map(({ consentedRole, staffRole, ...row }) => ({
		...row,
		role: lowerRole(consentedRole as Role, staffRole as Role)
	}));
}

export async function grantOwner(
	db: Db,
	grantId: string
): Promise<{ staffUserId: string; revokedByStaffId: string | null } | null> {
	const [row] = await db
		.select({
			staffUserId: oauthGrant.staffUserId,
			revokedByStaffId: oauthGrant.revokedByStaffId
		})
		.from(oauthGrant)
		.where(eq(oauthGrant.id, grantId));
	return row ?? null;
}

export interface BlockedGrantRow {
	id: string;
	staffUserId: string;
	staffName: string;
	clientHost: string;
	resource: string;
	issuer: string | null;
	revokedAt: Date;
	revokedByStaffId: string | null;
}

/** These say somebody else may hold the tokens, not that the person should be disconnected. */
const REPLAY_REASONS = ['code_reused', 'refresh_reused'];

// Any blocking grant refuses the client for every resource and issuer. Exceptions are named, so a
// new revocation reason blocks by default.
export function blocksConnection(db: Db): SQL {
	const newer = alias(oauthGrant, 'newer');
	return and(
		isNotNull(oauthGrant.revokedAt),
		isNull(oauthGrant.reallowedAt),
		or(
			isNull(oauthGrant.revokedReason),
			notInArray(oauthGrant.revokedReason, ['agent', 'client_deleted', 'client_changed'])
		),
		or(
			isNotNull(oauthGrant.issuer),
			and(
				or(
					isNull(oauthGrant.revokedByStaffId),
					ne(oauthGrant.revokedByStaffId, oauthGrant.staffUserId)
				),
				or(isNull(oauthGrant.revokedReason), notInArray(oauthGrant.revokedReason, REPLAY_REASONS))
			)
		),
		notExists(
			db
				.select({ one: sql`1` })
				.from(newer)
				.where(
					and(
						eq(newer.staffUserId, oauthGrant.staffUserId),
						eq(newer.clientId, oauthGrant.clientId),
						sql`${newer.issuer} IS NOT DISTINCT FROM ${oauthGrant.issuer}`,
						eq(newer.resource, oauthGrant.resource),
						or(
							gt(newer.createdAt, oauthGrant.createdAt),
							and(eq(newer.createdAt, oauthGrant.createdAt), gt(newer.id, oauthGrant.id))
						)
					)
				)
		)
	)!;
}

export async function connectionBlocked(
	db: Db,
	input: { staffId: string; clientId: string }
): Promise<boolean> {
	const [row] = await db
		.select({ id: oauthGrant.id })
		.from(oauthGrant)
		.where(
			and(
				eq(oauthGrant.staffUserId, input.staffId),
				eq(oauthGrant.clientId, input.clientId),
				blocksConnection(db)
			)
		)
		.limit(1);
	return row !== undefined;
}

export async function listBlockedGrants(
	db: Db,
	input: { staffId?: string } = {}
): Promise<BlockedGrantRow[]> {
	const rows = await db
		.select({
			id: oauthGrant.id,
			staffUserId: oauthGrant.staffUserId,
			staffName: staffUser.name,
			clientHost: oauthGrant.clientHost,
			resource: oauthGrant.resource,
			issuer: oauthGrant.issuer,
			revokedAt: oauthGrant.revokedAt,
			revokedByStaffId: oauthGrant.revokedByStaffId
		})
		.from(oauthGrant)
		.innerJoin(staffUser, eq(staffUser.id, oauthGrant.staffUserId))
		.where(
			and(
				isNull(staffUser.disabledAt),
				input.staffId ? eq(oauthGrant.staffUserId, input.staffId) : undefined,
				blocksConnection(db)
			)
		)
		.orderBy(desc(oauthGrant.revokedAt));
	return rows.map((row) => ({ ...row, revokedAt: row.revokedAt! }));
}

export function mayReallow(
	grant: { revokedByStaffId: string | null },
	caller: { id: string; role: Role }
): boolean {
	return caller.role === 'admin' || grant.revokedByStaffId === caller.id;
}

/** Conditional, so a double submit writes no event to the append-only log. */
export async function reallowGrant(
	db: Db,
	input: { grantId: string; byStaffId: string; role: Role }
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.update(oauthGrant)
			.set({ reallowedAt: new Date() })
			.where(
				and(
					eq(oauthGrant.id, input.grantId),
					blocksConnection(tx as unknown as Db),
					input.role === 'admin' ? undefined : eq(oauthGrant.revokedByStaffId, input.byStaffId)
				)
			)
			.returning({ clientHost: oauthGrant.clientHost, resource: oauthGrant.resource });
		if (!row) return false;
		await recordEvent(tx, {
			action: 'oauth_grant.reallowed',
			actor: { type: 'staff', id: input.byStaffId },
			subjectType: 'oauth_grant',
			subjectId: input.grantId,
			meta: { clientHost: row.clientHost, resource: row.resource }
		});
		return true;
	});
}
