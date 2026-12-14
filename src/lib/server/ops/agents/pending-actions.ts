import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { pendingAction } from '../../db/schema';
import { defineOperation } from '../define';
import { OpError } from '../errors';

const state = z.enum(['waiting', 'confirmed', 'rejected', 'expired', 'failed']);

/**
 * What became of a request an agent's call left waiting, read by the client
 * that made it: a 202 names the id, and this is how it finds out. REST only;
 * an MCP client is told by the elicitation or asks its person.
 *
 * Found by the grant, not the person: a pending action is the grant's, so a
 * second client of the same person, and the console (which has no grant),
 * get `not_found` rather than a view of what another client asked for.
 */
export const getPendingActionOp = defineOperation({
	name: 'pending_actions.get',
	title: 'Get pending action',
	summary: 'Read what became of a request of yours that was waiting for your person to decide.',
	// Every role may have caused one; the read is bounded by the grant below.
	role: 'contributor',
	// A principal never has a pending action: it is the grant's, and a principal has none.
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
			// A lapsed action nobody has swept yet has no outcome, but it can no
			// longer be confirmed (`claim` requires `expiresAt > now`), so it reads
			// as what it is.
			state:
				row.outcome ?? (row.expiresAt <= ctx.now ? ('expired' as const) : ('waiting' as const)),
			createdAt: row.createdAt.toISOString(),
			expiresAt: row.expiresAt.toISOString(),
			decidedAt: row.decidedAt?.toISOString() ?? null
		};
	}
});

/** Operations only an agent's client has any use for: the console has no grant. */
export const AGENT_OPERATIONS = [getPendingActionOp];
