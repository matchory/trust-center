import { and, asc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import { oauthGrant, pendingAction, staffUser } from '../db/schema';
import type { ConfirmedVia } from '../db/schema';
import { discardObjects, getStorage } from '../storage';
import { OpError } from './errors';
// The index, not the registry: importing it is what registers the operations.
import { getOperation } from './index';
import { runOperation } from './run';

export const PENDING_ACTION_TTL_MS = 24 * 60 * 60 * 1000;

/** A pending upload holds its whole file, so without a bound a leaked token could fill the table. */
export const PENDING_ACTIONS_PER_GRANT = 50;

export async function createPendingAction(
	db: Db,
	input: {
		grantId: string;
		operation: string;
		input: unknown;
		description: string;
		descriptions?: Record<string, string>;
		now?: Date;
	}
): Promise<string> {
	const now = input.now ?? new Date();

	// The grant's row is the lock the count is taken under, or two calls could both pass the cap.
	// `no key update` does not wait on the key-share locks of inserts referring to the grant.
	await db
		.select({ id: oauthGrant.id })
		.from(oauthGrant)
		.where(eq(oauthGrant.id, input.grantId))
		.for('no key update');
	const undecided = await db.$count(
		pendingAction,
		and(eq(pendingAction.grantId, input.grantId), isNull(pendingAction.decidedAt))
	);
	if (undecided >= PENDING_ACTIONS_PER_GRANT) {
		throw new OpError('precondition', {
			detail: `${PENDING_ACTIONS_PER_GRANT} requests of yours are already waiting for your person; ask them to confirm or reject some before asking for more`
		});
	}

	const [row] = await db
		.insert(pendingAction)
		.values({
			grantId: input.grantId,
			operation: input.operation,
			input: input.input,
			description: input.description,
			descriptions: input.descriptions ?? {},
			createdAt: now,
			expiresAt: new Date(now.getTime() + PENDING_ACTION_TTL_MS)
		})
		.returning({ id: pendingAction.id });
	return row!.id;
}

export interface PendingActionRow {
	id: string;
	grantId: string;
	staffUserId: string;
	clientHost: string;
	operation: string;
	description: string;
	createdAt: Date;
	expiresAt: Date;
}

/** Emptied once decided: an upload's input holds its whole file. */
const DECIDED = {};

async function decidable(db: Db, id: string, staffId: string) {
	const [row] = await db
		.select({
			id: pendingAction.id,
			grantId: pendingAction.grantId,
			operation: pendingAction.operation,
			staffUserId: oauthGrant.staffUserId,
			clientHost: oauthGrant.clientHost
		})
		.from(pendingAction)
		.innerJoin(oauthGrant, eq(oauthGrant.id, pendingAction.grantId))
		.where(eq(pendingAction.id, id));
	if (!row) throw new OpError('not_found');

	const [decider] = await db
		.select({ role: staffUser.role, disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.where(eq(staffUser.id, staffId));
	if (!decider || decider.disabledAt) throw new OpError('forbidden');
	if (row.staffUserId !== staffId && decider.role !== 'admin') throw new OpError('forbidden');
	return row;
}

/**
 * The conditional update is the lock, so of two confirmations one runs. The grant is checked too:
 * an action can be added just after its grant was revoked.
 */
async function claim(db: Db, id: string, now: Date) {
	const [row] = await db
		.update(pendingAction)
		.set({ decidedAt: now })
		.where(
			and(
				eq(pendingAction.id, id),
				isNull(pendingAction.decidedAt),
				gt(pendingAction.expiresAt, now),
				inArray(
					pendingAction.grantId,
					db.select({ id: oauthGrant.id }).from(oauthGrant).where(isNull(oauthGrant.revokedAt))
				)
			)
		)
		.returning();
	if (!row) {
		throw new OpError('conflict', { detail: 'already decided, expired, or its grant revoked' });
	}
	return row;
}

/**
 * A schema drops an unknown key silently: a request stored by an earlier version could run, change
 * nothing and be recorded as confirmed.
 */
function dropsAny(stored: unknown, parsed: unknown): boolean {
	if (typeof stored !== 'object' || stored === null) return false;
	if (typeof parsed !== 'object' || parsed === null) return true;
	return Object.entries(stored).some(
		([key, value]) => !(key in parsed) || dropsAny(value, (parsed as Record<string, unknown>)[key])
	);
}

/**
 * Claim, operation and outcome are one transaction, with the operation as a savepoint: a stale input
 * is recorded as failed, and a crash leaves the action undecided.
 */
export async function confirmPendingAction(
	db: Db,
	input: { id: string; staffId: string; via: ConfirmedVia; now?: Date }
): Promise<{ outcome: 'confirmed' | 'failed'; error?: OpError }> {
	const now = input.now ?? new Date();
	const target = await decidable(db, input.id, input.staffId);
	const actor = {
		kind: 'staff' as const,
		staffId: target.staffUserId,
		via: { kind: 'oauth' as const, grantId: target.grantId, clientHost: target.clientHost }
	};
	let fault: unknown;
	const discarded: string[] = [];

	const result = await db.transaction(async (raw) => {
		const tx = raw as unknown as Db;
		// Before the claim: a SCIM deactivation locks the person, then waits on the claimed action, so
		// locking them the other way round could deadlock.
		await tx
			.select({ id: staffUser.id })
			.from(staffUser)
			.where(eq(staffUser.id, target.staffUserId))
			.for('key share');
		const row = await claim(tx, input.id, now);
		const op = getOperation(row.operation);

		try {
			if (!op) throw new OpError('not_found', { detail: `no operation ${row.operation}` });
			const parsed = op.input.safeParse(row.input);
			if (!parsed.success || dropsAny(row.input, parsed.data)) {
				throw new OpError('precondition', {
					reason: 'outdated',
					detail: 'asked for under an earlier version, which this one no longer understands'
				});
			}
			await runOperation(op, actor, row.input, {
				db: tx,
				skipAgentMode: true,
				confirmation: {
					confirmedVia: input.via,
					confirmedBy: input.staffId,
					pendingActionId: input.id
				},
				discard: (keys) => {
					discarded.push(...keys);
				}
			});
		} catch (cause) {
			await tx
				.update(pendingAction)
				.set({ outcome: 'failed', input: DECIDED })
				.where(eq(pendingAction.id, input.id));
			// The code only: a detail can quote the agent's input, and the audit log is never corrected.
			await recordEvent(tx, {
				action: 'pending_action.failed',
				actor: { type: 'staff', id: input.staffId },
				subjectType: 'pending_action',
				subjectId: input.id,
				meta: {
					operation: row.operation,
					confirmedVia: input.via,
					error: cause instanceof OpError ? cause.code : 'fault'
				}
			});
			if (cause instanceof OpError) return { outcome: 'failed' as const, error: cause };
			// Recorded and committed first, then rethrown after the transaction.
			fault = cause;
			return { outcome: 'failed' as const };
		}

		await tx
			.update(pendingAction)
			.set({ outcome: 'confirmed', confirmedVia: input.via, input: DECIDED })
			.where(eq(pendingAction.id, input.id));
		await recordEvent(tx, {
			action: 'pending_action.confirmed',
			actor: { type: 'staff', id: input.staffId },
			subjectType: 'pending_action',
			subjectId: input.id,
			meta: { operation: row.operation, confirmedVia: input.via }
		});
		return { outcome: 'confirmed' as const };
	});

	if (discarded.length > 0) await discardObjects(getStorage(), discarded);
	if (fault !== undefined) throw fault;
	return result;
}

export async function rejectPendingAction(
	db: Db,
	input: { id: string; staffId: string; now?: Date }
): Promise<void> {
	const now = input.now ?? new Date();
	await decidable(db, input.id, input.staffId);
	await db.transaction(async (raw) => {
		const tx = raw as unknown as Db;
		const row = await claim(tx, input.id, now);
		await tx
			.update(pendingAction)
			.set({ outcome: 'rejected', input: DECIDED })
			.where(eq(pendingAction.id, input.id));
		await recordEvent(tx, {
			action: 'pending_action.rejected',
			actor: { type: 'staff', id: input.staffId },
			subjectType: 'pending_action',
			subjectId: input.id,
			meta: { operation: row.operation, reason: 'rejected' }
		});
	});
}

export async function rejectGrantPendingActions(
	db: Db,
	input: { grantId: string; now?: Date }
): Promise<number> {
	const now = input.now ?? new Date();
	return db.transaction(async (raw) => {
		const tx = raw as unknown as Db;
		const rows = await tx
			.update(pendingAction)
			.set({ decidedAt: now, outcome: 'rejected', input: DECIDED })
			.where(and(eq(pendingAction.grantId, input.grantId), isNull(pendingAction.decidedAt)))
			.returning({ id: pendingAction.id, operation: pendingAction.operation });
		for (const row of rows) {
			await recordEvent(tx, {
				action: 'pending_action.rejected',
				actor: { type: 'system', id: null },
				subjectType: 'pending_action',
				subjectId: row.id,
				meta: { operation: row.operation, reason: 'revoked' }
			});
		}
		return rows.length;
	});
}

export async function expirePendingActions(
	db: Db,
	now: Date,
	scope: { grantIds?: readonly string[] } = {}
): Promise<number> {
	return db.transaction(async (raw) => {
		const tx = raw as unknown as Db;
		const rows = await tx
			.update(pendingAction)
			.set({ decidedAt: now, outcome: 'expired', input: DECIDED })
			.where(
				and(
					isNull(pendingAction.decidedAt),
					lte(pendingAction.expiresAt, now),
					scope.grantIds ? inArray(pendingAction.grantId, [...scope.grantIds]) : undefined
				)
			)
			.returning({ id: pendingAction.id, operation: pendingAction.operation });
		for (const row of rows) {
			await recordEvent(tx, {
				action: 'pending_action.rejected',
				actor: { type: 'system', id: null },
				subjectType: 'pending_action',
				subjectId: row.id,
				meta: { operation: row.operation, reason: 'expired' }
			});
		}
		return rows.length;
	});
}

export async function listPendingActions(
	db: Db,
	input: { staffId?: string; now?: Date; locale?: string } = {}
): Promise<PendingActionRow[]> {
	const now = input.now ?? new Date();
	const conditions = [
		isNull(pendingAction.decidedAt),
		gt(pendingAction.expiresAt, now),
		isNull(oauthGrant.revokedAt)
	];
	if (input.staffId) conditions.push(eq(oauthGrant.staffUserId, input.staffId));
	return db
		.select({
			id: pendingAction.id,
			grantId: pendingAction.grantId,
			staffUserId: oauthGrant.staffUserId,
			clientHost: oauthGrant.clientHost,
			operation: pendingAction.operation,
			description: input.locale
				? sql<string>`coalesce(${pendingAction.descriptions}->>${input.locale}, ${pendingAction.description})`
				: pendingAction.description,
			createdAt: pendingAction.createdAt,
			expiresAt: pendingAction.expiresAt
		})
		.from(pendingAction)
		.innerJoin(oauthGrant, eq(oauthGrant.id, pendingAction.grantId))
		.where(and(...conditions))
		.orderBy(asc(pendingAction.createdAt));
}
