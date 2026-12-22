import { and, asc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import { oauthGrant, pendingAction, staffUser } from '../db/schema';
import type { ConfirmedVia } from '../db/schema';
import { discardObjects, getStorage } from '../storage';
import { OpError } from './errors';
// From the index, not the registry: importing it is what registers the
// operations, and a confirmation can be the first thing a process does with
// them (the console's agents page imports nothing else that would).
import { getOperation } from './index';
import { runOperation } from './run';

/** How long a person has to confirm or reject an agent's request (spec §Agent modes). */
export const PENDING_ACTION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * How many actions one grant may leave undecided. Each keeps its input until
 * it is decided, and an upload's input is its whole file, so without a bound
 * a leaked token fills the table with whatever it sends. A person asked to
 * decide fifty things has stopped reading them; an agent that got there is
 * told to have some decided first.
 */
export const PENDING_ACTIONS_PER_GRANT = 50;

/**
 * Records what an agent asked for and must not do alone. The input is the
 * parsed input, so confirming it later runs exactly what was described.
 */
export async function createPendingAction(
	db: Db,
	input: {
		grantId: string;
		operation: string;
		input: unknown;
		/** In English; `descriptions` holds it in the other locales (`sentences`). */
		description: string;
		descriptions?: Record<string, string>;
		now?: Date;
	}
): Promise<string> {
	const now = input.now ?? new Date();

	// The grant's row is the lock the count is taken under, held to the end of
	// the caller's transaction: two calls at once would otherwise both count
	// forty-nine. `no key update`, so it does not wait on the key-share lock an
	// insert of another row referring to the grant holds. An expired action
	// counts until the sweep has emptied its input, which is what is bounded.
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

/**
 * What a decided action's input becomes. The input is needed only to run it;
 * the description and the audit events record what was asked and what came
 * of it. Kept, an upload's would hold its whole file as base64 for good.
 */
const DECIDED = {};

/** The grant behind a pending action, and whether `staffId` may decide it. */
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

	// The grant's own person, or an admin; read fresh, like every operation.
	const [decider] = await db
		.select({ role: staffUser.role, disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.where(eq(staffUser.id, staffId));
	if (!decider || decider.disabledAt) throw new OpError('forbidden');
	if (row.staffUserId !== staffId && decider.role !== 'admin') throw new OpError('forbidden');
	return row;
}

/**
 * Claims the row for a decision: the conditional update is the lock, so of
 * two confirmations (a double click, the client and the console at once)
 * exactly one finds it undecided and runs the operation. The grant is part
 * of the condition: revoking one rejects what it left waiting, but a call
 * that verified its token just before can add a pending action just after,
 * and a grant that no longer acts for its person must not act through a
 * click either.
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
 * Whether `parsed` lacks a key `stored` has, at any depth. A schema drops a key
 * it does not know without a word, so a request to move a row, stored while its
 * update still took a position, would run, change nothing and be recorded as
 * confirmed.
 */
function dropsAny(stored: unknown, parsed: unknown): boolean {
	if (typeof stored !== 'object' || stored === null) return false;
	if (typeof parsed !== 'object' || parsed === null) return true;
	return Object.entries(stored).some(
		([key, value]) => !(key in parsed) || dropsAny(value, (parsed as Record<string, unknown>)[key])
	);
}

/**
 * Runs what the agent asked for, as the grant's person (spec §Agent modes):
 * the operation's own audit event names the person with the agent beside them
 * and the `confirmation`; `pending_action.confirmed` names whoever decided.
 *
 * The claim, the operation and the outcome are one transaction, the operation
 * nested in it as a savepoint. A stale input rolls back only the savepoint, so
 * the action is recorded as `failed`, audited as `pending_action.failed`, with
 * nothing else written. A crash anywhere before the commit rolls back the
 * claim with everything else, so the action is left undecided, to be confirmed
 * again or to lapse, rather than decided with no outcome and nothing to retry
 * or expire it. For the same reason a stored object the operation discarded is
 * deleted after this transaction commits, not when the savepoint is released.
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
		// A transaction carries the same query API as `Db`, as in `runOperation`.
		const tx = raw as unknown as Db;
		// The person before the claim. What the operation writes can name them
		// (a file's uploader), which takes this lock anyway, but only after the
		// action is claimed; a refused sign-in or a SCIM deactivation locks the
		// person and then waits on that claimed action. Taken first, the two
		// lock in the same order and one simply waits for the other.
		await tx
			.select({ id: staffUser.id })
			.from(staffUser)
			.where(eq(staffUser.id, target.staffUserId))
			.for('key share');
		const row = await claim(tx, input.id, now);
		const op = getOperation(row.operation);

		try {
			if (!op) throw new OpError('not_found', { detail: `no operation ${row.operation}` });
			// What was stored had been parsed, so it parses to itself unless an
			// upgrade changed the operation's input in between.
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
			// The code only: a detail can quote the input, and the input is the
			// agent's, so nothing in it is fit for a column that is never corrected.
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
			// A fault is still the outcome of this decision, so it is recorded and
			// committed; it is rethrown once the transaction is, to travel as one.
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

/**
 * The claim, the outcome and the event are one transaction, as in a
 * confirmation and for its reason: stopped between them, the action would be
 * decided with no outcome and its input kept, and nothing retries or expires a
 * decided action.
 */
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

/**
 * Rejects every undecided action of a grant, for its revocation: a grant that
 * no longer acts for its person leaves nothing behind that a click could still
 * run. Audited as `system`, the revocation itself names who revoked.
 *
 * One transaction, so every action rejected has its event. `db` may be the
 * revocation's own transaction, in which this one is a savepoint of it.
 */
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

/**
 * Undecided actions past their 24 hours. Audited as rejected (spec §Agent
 * modes). `grantIds` narrows it to some grants' actions, for a test that must
 * leave every other file's rows alone; the job sweeps them all.
 *
 * One transaction: a sweep stopped part-way expires nothing, and the next one
 * finds every lapsed action still undecided, with its event still to write.
 */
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

/**
 * Undecided, unexpired actions, a person's own or (no `staffId`) everyone's,
 * described in `locale`, or in English where the row has no such sentence (one
 * stored before there were any).
 */
export async function listPendingActions(
	db: Db,
	input: { staffId?: string; now?: Date; locale?: string } = {}
): Promise<PendingActionRow[]> {
	const now = input.now ?? new Date();
	const conditions = [
		isNull(pendingAction.decidedAt),
		gt(pendingAction.expiresAt, now),
		// What `claim` would refuse is not offered for a decision.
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
