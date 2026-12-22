import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import { uniqueViolationField } from '../admin/actions';
import { ROLE_RANK } from '../auth/roles';
import { pgConstraintName, pgErrorCode } from '../db/errors';
import { getConfig } from '../config';
import type { Db } from '../db';
import { getDb } from '../db/instance';
import { oauthGrant, servicePrincipal, staffUser } from '../db/schema';
import { discardObjects, getStorage } from '../storage';
import type { Scope } from '../../scopes';
import type {
	Actor,
	AnyOperation,
	Confirmation,
	OpContext,
	Role,
	ServiceActor,
	StaffActor
} from './define';
import { OP_ERROR_REASONS, OpError, type OpErrorReason } from './errors';
import { createPendingAction } from './pending';
import { reviewedTypes } from './review';
import { sentences } from './sentences';

export function lowerRole(a: Role, b: Role): Role {
	return ROLE_RANK[a] <= ROLE_RANK[b] ? a : b;
}

export interface RunOptions {
	db?: Db;
	skipAgentMode?: boolean;
	confirmation?: Confirmation;
	/** Given when `db` is a transaction this call does not own: its own commit is only a savepoint. */
	discard?: (keys: readonly string[]) => void;
	locale?: string;
	ip?: string;
	ua?: string;
}

export async function runOperation(
	op: AnyOperation,
	actor: Actor,
	rawInput: unknown,
	opts: RunOptions = {}
): Promise<unknown> {
	const db = opts.db ?? getDb();
	const who =
		actor.kind === 'service'
			? await servicePrincipalOf(db, actor, op)
			: await personOf(db, actor, op);
	if (op.replaced && typeof rawInput === 'object' && rawInput !== null) {
		const named = Object.keys(op.replaced).find((key) => key in rawInput);
		if (named) throw new OpError('invalid', { field: named, detail: op.replaced[named] });
	}
	const parsed = op.input.safeParse(rawInput);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		throw new OpError('invalid', {
			field: issue?.path.join('.') || undefined,
			detail: issue?.message,
			reason: issue && reasonOf(issue)
		});
	}
	const input = parsed.data;

	// Deleted only after the commit, so no rollback can leave a row naming a missing object.
	const discarded: string[] = [];
	const ctx: OpContext = {
		db,
		actor: who,
		now: new Date(),
		locale: opts.locale ?? getConfig().defaultLocale,
		confirmation: opts.confirmation,
		ip: opts.ip,
		ua: opts.ua,
		discard: (keys) => {
			discarded.push(...keys);
		}
	};

	// The mode is decided in the operation's own transaction, on rows `current` has locked.
	const grantId =
		who.kind === 'staff' && who.via.kind === 'oauth' && !opts.skipAgentMode
			? who.via.grantId
			: undefined;
	let pending: { id: string } | undefined;

	try {
		const output = await db.transaction(async (raw) => {
			const tx = raw as unknown as Db;
			const txCtx = { ...ctx, db: tx };
			if (who.kind === 'service' || grantId) {
				const current = op.current ? await op.current(txCtx, input) : undefined;
				let mode = typeof op.agent === 'function' ? op.agent(input, current) : op.agent;
				if (mode === 'never') throw new OpError('forbidden');
				if (
					mode === 'allowed' &&
					grantId &&
					op.review?.when(input, current) &&
					(await reviewedTypes(tx)).includes(op.review.type)
				) {
					mode = 'confirm';
				}
				if (who.kind === 'service') {
					const required = mode === 'confirm' ? op.strongScope : op.scope;
					if (!required) throw new OpError('forbidden');
					if (!who.scopes.includes(required)) throw new OpError('forbidden', { scope: required });
				} else if (mode === 'confirm') {
					// Thrown after the commit: thrown here, it would roll the pending action back.
					pending = {
						id: await createPendingAction(tx, {
							grantId: grantId!,
							operation: op.name,
							input: op.pin ? op.pin(input, current) : input,
							...(op.describe
								? sentences((locale) => op.describe!(input, current, locale))
								: { description: op.summary })
						})
					};
					return undefined;
				}
			}
			return op.run(txCtx, input);
		});
		if (pending) throw new OpError('confirmation_required', { pendingActionId: pending.id });
		if (opts.discard) opts.discard(discarded);
		else if (discarded.length > 0) await discardObjects(getStorage(), discarded);
		return output;
	} catch (cause) {
		if (op.uniqueField && uniqueViolationField(cause, op.uniqueField)) {
			throw new OpError('conflict', { field: op.uniqueField });
		}
		// 23001 is an explicit RESTRICT, 23503 a missing target.
		const code = pgErrorCode(cause);
		if (code === '23503' || code === '23001') {
			const constraint = pgConstraintName(cause);
			throw new OpError('invalid', {
				field: code === '23503' && constraint ? op.foreignKeyFields?.[constraint] : undefined,
				detail:
					code === '23503'
						? 'it refers to something that does not exist'
						: 'something else still refers to it'
			});
		}
		throw cause;
	}
}

async function personOf(
	db: Db,
	actor: StaffActor,
	op: AnyOperation
): Promise<StaffActor & { role: Role }> {
	const [person] = await db
		.select({ role: staffUser.role, disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.where(eq(staffUser.id, actor.staffId));
	if (!person || person.disabledAt) throw new OpError('forbidden');
	let role = person.role as Role;
	if (actor.via.kind === 'oauth') {
		const [grant] = await db
			.select({ consentedRole: oauthGrant.consentedRole })
			.from(oauthGrant)
			.where(eq(oauthGrant.id, actor.via.grantId));
		if (!grant) throw new OpError('forbidden');
		role = lowerRole(role, grant.consentedRole as Role);
	}
	if (ROLE_RANK[role] < ROLE_RANK[op.role]) throw new OpError('forbidden');
	return { ...actor, role };
}

async function servicePrincipalOf(
	db: Db,
	actor: ServiceActor,
	op: AnyOperation
): Promise<ServiceActor & { scopes: readonly Scope[] }> {
	const [principal] = await db
		.select({ scopes: servicePrincipal.scopes, disabledAt: servicePrincipal.disabledAt })
		.from(servicePrincipal)
		.where(eq(servicePrincipal.id, actor.principalId));
	if (!principal || principal.disabledAt) throw new OpError('forbidden');
	const scopes = actor.tokenScopes.filter((scope) => principal.scopes.includes(scope));
	if (op.scope === null) throw new OpError('forbidden');
	// Before the transaction: `current` would tell a principal without the scope which ids exist.
	const strong = op.strongScope;
	if (!scopes.includes(op.scope) && !(strong && scopes.includes(strong))) {
		throw new OpError('forbidden', { scope: op.scope });
	}
	return { ...actor, scopes };
}

function reasonOf(issue: z.core.$ZodIssue): OpErrorReason | undefined {
	if (issue.code === 'too_big') {
		if (issue.origin === 'string') return 'too_long';
		if (issue.origin === 'array') return 'too_many';
	}
	if (issue.code === 'custom') {
		const reason: unknown = issue.params?.reason;
		return OP_ERROR_REASONS.find((known) => known === reason);
	}
	return undefined;
}
