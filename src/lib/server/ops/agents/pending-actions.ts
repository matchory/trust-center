import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { pendingAction } from '../../db/schema';
import { defineOperation } from '../define';
import { OpError } from '../errors';

const state = z.enum(['waiting', 'confirmed', 'rejected', 'expired', 'failed']);

/** Found by the grant, not the person: another client of the same person must not see it. */
export const getPendingActionOp = defineOperation({
	name: 'pending_actions.get',
	title: 'Get pending action',
	summary: 'Read what became of a request of yours that was waiting for your person to decide.',
	role: 'contributor',
	scope: null,
	readOnly: true,
	agent: 'allowed',
	input: z.object({ id: z.string().uuid() }),
	output: z.object({
		id: z.string(),
		operation: z.string(),
		description: z.string(),
		state,
		createdAt: z.string(),
		expiresAt: z.string(),
		decidedAt: z.string().nullable()
	}),
	run: async (ctx, input) => {
		if (ctx.actor.kind !== 'staff' || ctx.actor.via.kind !== 'oauth') {
			throw new OpError('not_found');
		}
		const [row] = await ctx.db
			.select()
			.from(pendingAction)
			.where(and(eq(pendingAction.id, input.id), eq(pendingAction.grantId, ctx.actor.via.grantId)));
		if (!row) throw new OpError('not_found');
		return {
			id: row.id,
			operation: row.operation,
			description: row.description,
			// Lapsed but not yet swept: it can no longer be confirmed.
			state:
				row.outcome ?? (row.expiresAt <= ctx.now ? ('expired' as const) : ('waiting' as const)),
			createdAt: row.createdAt.toISOString(),
			expiresAt: row.expiresAt.toISOString(),
			decidedAt: row.decidedAt?.toISOString() ?? null
		};
	}
});

export const AGENT_OPERATIONS = [getPendingActionOp];
