import type { Db } from '../db';
import { pendingAction } from '../db/schema';

/** How long a person has to confirm or reject an agent's request (spec §Agent modes). */
export const PENDING_ACTION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Records what an agent asked for and must not do alone. The input is the
 * parsed input, so confirming it later runs exactly what was described.
 */
export async function createPendingAction(
	db: Db,
	input: { grantId: string; operation: string; input: unknown; description: string; now?: Date }
): Promise<string> {
	const now = input.now ?? new Date();
	const [row] = await db
		.insert(pendingAction)
		.values({
			grantId: input.grantId,
			operation: input.operation,
			input: input.input,
			description: input.description,
			createdAt: now,
			expiresAt: new Date(now.getTime() + PENDING_ACTION_TTL_MS)
		})
		.returning({ id: pendingAction.id });
	return row!.id;
}
