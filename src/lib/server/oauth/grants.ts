import { and, desc, eq, gt, isNotNull, isNull, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import { oauthGrant, staffUser } from '../db/schema';
import type { Role } from '../ops/define';
import { rejectGrantPendingActions } from '../ops/pending';
import { lowerRole } from '../ops/run';

/**
 * A person's consent for one client to act as them against one resource
 * (operations spec §Identity and OAuth), audited as the person's own act.
 */
export async function createGrant(
	db: Db,
	input: {
		staffId: string;
		clientId: string;
		clientHost: string;
		resource: string;
		/** The role the consent page showed, which is the most the agent acts with. */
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

/**
 * Ends a grant: its tokens stop verifying (they are checked against the
 * grant), and its undecided pending actions are rejected, so nothing it asked
 * for can still run. Audited once; a second revocation changes nothing and
 * records nothing. `byStaffId` null means the server ended it (a replayed
 * refresh token).
 */
export async function revokeGrant(
	db: Db,
	input: {
		grantId: string;
		byStaffId: string | null;
		/** The inbound API token that ended it (SCIM), when no person did. */
		byTokenId?: string;
		reason?: string;
		/** Set when the grant's own client asked (RFC 7009), with where it asked from. */
		throughAgent?: { ip?: string; ua?: string };
		now?: Date;
	}
): Promise<void> {
	const now = input.now ?? new Date();
	// One transaction: the log is the record of who ended a connection, so a
	// grant must not end without its event, nor keep an action it left waiting.
	await db.transaction(async (tx) => {
		const [row] = await tx
			.update(oauthGrant)
			.set({ revokedAt: now })
			.where(and(eq(oauthGrant.id, input.grantId), isNull(oauthGrant.revokedAt)))
			.returning({ clientHost: oauthGrant.clientHost, resource: oauthGrant.resource });
		if (!row) return;

		await rejectGrantPendingActions(tx, { grantId: input.grantId, now });
		await recordEvent(tx, {
			action: 'oauth_grant.revoked',
			// A client that revokes holds one of the grant's tokens and nothing
			// else, so the person is the actor through that agent, not in person.
			actor: input.byStaffId
				? {
						type: 'staff',
						id: input.byStaffId,
						...(input.throughAgent && {
							via: { grantId: input.grantId, clientHost: row.clientHost }
						})
					}
				: input.byTokenId
					? { type: 'api-token', id: input.byTokenId }
					: { type: 'system', id: null },
			subjectType: 'oauth_grant',
			subjectId: input.grantId,
			ip: input.throughAgent?.ip,
			ua: input.throughAgent?.ua,
			meta: {
				clientHost: row.clientHost,
				resource: row.resource,
				...(input.reason !== undefined && { reason: input.reason })
			}
		});
	});
}

/**
 * Ends every live grant of a person the server has just refused to sign in as
 * gone, each as `revokeGrant` ends one: pending actions rejected, one event.
 */
export async function revokeStaffGrants(
	db: Db,
	input: { staffId: string; reason: string; byTokenId?: string }
): Promise<void> {
	const live = await db
		.select({ id: oauthGrant.id })
		.from(oauthGrant)
		.where(and(eq(oauthGrant.staffUserId, input.staffId), isNull(oauthGrant.revokedAt)));
	for (const grant of live) {
		await revokeGrant(db, {
			grantId: grant.id,
			byStaffId: null,
			byTokenId: input.byTokenId,
			reason: input.reason
		});
	}
}

export interface GrantRow {
	id: string;
	staffUserId: string;
	staffName: string;
	clientHost: string;
	resource: string;
	/** The trusted issuer that connected it automatically; null for a grant the person consented to. */
	issuer: string | null;
	/** What the agent acts with now: the lower of the consented role and the person's. */
	role: Role;
	createdAt: Date;
	lastUsedAt: Date | null;
}

/** Live grants, a person's own or (no `staffId`) everyone's, newest first. */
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

/** The grant's person, for a revocation's authorisation. */
export async function grantOwner(db: Db, grantId: string): Promise<string | null> {
	const [row] = await db
		.select({ staffUserId: oauthGrant.staffUserId })
		.from(oauthGrant)
		.where(eq(oauthGrant.id, grantId));
	return row?.staffUserId ?? null;
}

export interface BlockedGrantRow {
	id: string;
	staffUserId: string;
	staffName: string;
	clientHost: string;
	resource: string;
	issuer: string;
	revokedAt: Date;
}

/**
 * Revoked issuer grants still blocking their tuple: the latest of its own
 * issuer for the person, client and resource, and not allowed again. This is
 * the exchange's own test (`enterprise.ts`, "Revocation sticks"), so what is
 * listed here is exactly what "Allow again" has to clear for Claude to
 * reconnect.
 */
export async function listBlockedIssuerGrants(
	db: Db,
	input: { staffId?: string } = {}
): Promise<BlockedGrantRow[]> {
	const newer = alias(oauthGrant, 'newer');
	const rows = await db
		.select({
			id: oauthGrant.id,
			staffUserId: oauthGrant.staffUserId,
			staffName: staffUser.name,
			clientHost: oauthGrant.clientHost,
			resource: oauthGrant.resource,
			issuer: oauthGrant.issuer,
			revokedAt: oauthGrant.revokedAt
		})
		.from(oauthGrant)
		.innerJoin(staffUser, eq(staffUser.id, oauthGrant.staffUserId))
		.where(
			and(
				// A disabled person is refused for being disabled whatever the block says;
				// theirs is listed again once they are re-enabled.
				isNull(staffUser.disabledAt),
				isNotNull(oauthGrant.issuer),
				isNotNull(oauthGrant.revokedAt),
				isNull(oauthGrant.reallowedAt),
				input.staffId ? eq(oauthGrant.staffUserId, input.staffId) : undefined,
				notExists(
					db
						.select({ one: sql`1` })
						.from(newer)
						.where(
							and(
								eq(newer.staffUserId, oauthGrant.staffUserId),
								eq(newer.clientId, oauthGrant.clientId),
								eq(newer.resource, oauthGrant.resource),
								eq(newer.issuer, oauthGrant.issuer),
								or(
									gt(newer.createdAt, oauthGrant.createdAt),
									and(eq(newer.createdAt, oauthGrant.createdAt), gt(newer.id, oauthGrant.id))
								)
							)
						)
				)
			)
		)
		.orderBy(desc(oauthGrant.revokedAt));
	return rows.map((row) => ({ ...row, issuer: row.issuer!, revokedAt: row.revokedAt! }));
}

/**
 * Lets Claude reconnect after a revocation. Conditional, so the event is
 * recorded only when the row changed: a double submit or a stale tab records
 * nothing (the log is append-only).
 */
export async function reallowGrant(
	db: Db,
	input: { grantId: string; byStaffId: string }
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.update(oauthGrant)
			.set({ reallowedAt: new Date() })
			.where(
				and(
					eq(oauthGrant.id, input.grantId),
					isNotNull(oauthGrant.issuer),
					isNotNull(oauthGrant.revokedAt),
					isNull(oauthGrant.reallowedAt)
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
