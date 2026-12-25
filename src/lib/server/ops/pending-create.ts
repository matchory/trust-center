import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db';
import { oauthGrant, pendingAction } from '../db/schema';
import { OpError } from './errors';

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
