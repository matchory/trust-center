import {
	and,
	desc,
	eq,
	gt,
	isNotNull,
	isNull,
	ne,
	notExists,
	or,
	sql,
	type SQL
} from 'drizzle-orm';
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
 * for can still run. `byStaffId` null means the server ended it (a replayed
 * refresh token).
 *
 * A second revocation changes nothing and records nothing, unless the first
 * was the person's own or the agent's and the second is stronger (an admin,
 * SCIM, a refused sign-in): then it takes the row over, so the person can no
 * longer allow again what it meant to stop, and records `oauth_grant.revoked`
 * as its own act. A double submit records nothing.
 *
 * The row keeps who ended it, for who may allow it again: the staff member
 * only for a revocation on the console, never for the agent's own (RFC 7009),
 * which is recorded as the reason `agent` and blocks nothing.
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
	const revokedByStaffId = input.throughAgent ? null : input.byStaffId;
	await db.transaction(async (tx) => {
		// The foreign key on `revoked_by_staff_id` takes this same lock once the
		// row below is updated, which is the wrong order: an exchange, SCIM and a
		// refused sign-in lock the person first and the grant second, and a
		// person revoking their own grant meanwhile would deadlock with them.
		// Taken first, it waits for them instead.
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

		// Already ended, by the person or by the agent: a stronger revoker takes
		// it over, or the person could allow again what an admin, SCIM or a
		// refused sign-in meant to stop. A revocation that is already admin-only
		// is left as it was, so its record (SCIM's reason) stands. Its pending
		// actions were rejected when it first ended.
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
			// A client that revokes holds one of the grant's tokens and nothing
			// else, so the person is the actor through that agent, not in person.
			actor: input.byStaffId
				? {
						type: 'staff',
						id: input.byStaffId,
						...(input.throughAgent && {
							via: { grantId: input.grantId, clientHost: changed.clientHost }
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
				clientHost: changed.clientHost,
				resource: changed.resource,
				...(input.reason !== undefined && { reason: input.reason })
			}
		});
	});
}

/**
 * How strongly a revocation says the person should not be connected, for
 * which revoker a later revocation of the same grant takes over from: an
 * admin (somebody other than the grant's person), SCIM, a refused sign-in or
 * the server, the person themselves, the agent itself. Only an admin may
 * revoke another person's grant, so "somebody else" is an admin.
 */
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

/**
 * Ends every live grant of a person the server has just refused to sign in as
 * gone, each as `revokeGrant` ends one: pending actions rejected, one event.
 *
 * The person's row is locked before the live grants are read, as every path
 * that creates a grant locks it first: a grant committed concurrently is then
 * either seen here or created after, by a path that finds the refusal. Pass
 * the caller's transaction to keep the lock, and the revocations, with
 * whatever else it decided; called with the pool it is its own transaction.
 */
export async function revokeStaffGrants(
	db: Db,
	input: { staffId: string; reason: string; byTokenId?: string }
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
			.where(and(eq(oauthGrant.staffUserId, input.staffId), isNull(oauthGrant.revokedAt)));
		for (const grant of live) {
			await revokeGrant(tx as unknown as Db, {
				grantId: grant.id,
				byStaffId: null,
				byTokenId: input.byTokenId,
				reason: input.reason
			});
		}
	});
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

/** The grant's person and who revoked it, for a revocation's or a re-allowing's authorisation. */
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
	issuer: string;
	revokedAt: Date;
	/** Who revoked it on the console; null for SCIM, a refused sign-in or the server. */
	revokedByStaffId: string | null;
}

/**
 * Whether an `oauth_grant` row blocks Claude from connecting its person
 * through its client (spec §Revocation sticks): the one rule both the
 * exchange and the Agents page read, so what is listed as blocking is exactly
 * what "Allow again" has to clear.
 *
 * A row blocks when it is an issuer grant, revoked, not allowed again, not
 * ended by the agent itself, and the newest (`created_at`, then `id`) of its
 * own issuer and resource among the person's grants for the client. Newest
 * per issuer and resource, so a newer grant of another issuer or the other
 * resource cannot hide an older revocation; and any blocking row refuses the
 * person and client whatever the resource and issuer asked for, so revoking
 * Claude's `/mcp` connection does not leave it `/api/v2`, or a second trusted
 * Claude organisation. Consent grants (null issuer) are outside it.
 */
export function blocksConnection(db: Db): SQL {
	const newer = alias(oauthGrant, 'newer');
	return and(
		isNotNull(oauthGrant.issuer),
		isNotNull(oauthGrant.revokedAt),
		isNull(oauthGrant.reallowedAt),
		or(isNull(oauthGrant.revokedReason), ne(oauthGrant.revokedReason, 'agent')),
		notExists(
			db
				.select({ one: sql`1` })
				.from(newer)
				.where(
					and(
						eq(newer.staffUserId, oauthGrant.staffUserId),
						eq(newer.clientId, oauthGrant.clientId),
						eq(newer.issuer, oauthGrant.issuer),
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

/** Revoked issuer grants still blocking their person and client (`blocksConnection`). */
export async function listBlockedIssuerGrants(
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
				// A disabled person is refused for being disabled whatever the block says;
				// theirs is listed again once they are re-enabled.
				isNull(staffUser.disabledAt),
				input.staffId ? eq(oauthGrant.staffUserId, input.staffId) : undefined,
				blocksConnection(db)
			)
		)
		.orderBy(desc(oauthGrant.revokedAt));
	return rows.map((row) => ({ ...row, issuer: row.issuer!, revokedAt: row.revokedAt! }));
}

/**
 * Who may allow a revoked issuer grant again: an admin any, anyone else only
 * a revocation they made themselves on the console. One made by an admin, by
 * SCIM or by a refused sign-in says the person should not be connected, and
 * the person is not the one to overrule it.
 */
export function mayReallow(
	grant: { revokedByStaffId: string | null },
	caller: { id: string; role: Role }
): boolean {
	return caller.role === 'admin' || grant.revokedByStaffId === caller.id;
}

/**
 * Lets Claude reconnect after a revocation. Conditional, so the event is
 * recorded only when the row changed: a double submit or a stale tab records
 * nothing (the log is append-only). The `mayReallow` rule is part of the
 * condition, so it holds here and not only in the route that calls this.
 */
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
					isNotNull(oauthGrant.issuer),
					isNotNull(oauthGrant.revokedAt),
					isNull(oauthGrant.reallowedAt),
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
