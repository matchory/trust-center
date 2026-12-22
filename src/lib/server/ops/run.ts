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

/**
 * The role an agent acts with: the lower of the one its person consented to
 * and the one they hold now. A promotion therefore reaches an existing agent
 * only through a new consent, and a demotion as soon as the person's row has
 * it, which is at their next sign-in (the only writer of `staff_user.role`).
 */
export function lowerRole(a: Role, b: Role): Role {
	return ROLE_RANK[a] <= ROLE_RANK[b] ? a : b;
}

export interface RunOptions {
	db?: Db;
	/** For a confirmed pending action: the person already decided. */
	skipAgentMode?: boolean;
	confirmation?: Confirmation;
	/**
	 * Given when `db` is a transaction this call does not own (a confirmation's):
	 * the keys the operation discarded go to the owner, to be deleted after its
	 * own commit, since this call's commit is only a savepoint's release.
	 */
	discard?: (keys: readonly string[]) => void;
	locale?: string;
	ip?: string;
	ua?: string;
}

/**
 * Every call of every operation, from every transport, goes through here and
 * in this order (operations spec §Operations): the person is read fresh, the
 * role checked, the input parsed, the agent mode applied, and the work done in
 * one transaction. A service principal is read fresh in the person's place and
 * checked by scope instead of role, the scope decided with the mode. A check
 * added here is a check every entry point has.
 */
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

	// Collected per call and dropped with a transaction that fails, so an object
	// is deleted only once nothing can roll its row back.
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

	// The console is the person acting; only an agent's or a service
	// principal's call has a mode. It is decided in the operation's own
	// transaction, from a `current` that locks what it reads, so a row published
	// between the decision and the write cannot be deleted under an `allowed`
	// the decision no longer holds for. A confirmation skips it: the person
	// decided. That is a staff actor's alone; a principal has no person to ask.
	const grantId =
		who.kind === 'staff' && who.via.kind === 'oauth' && !opts.skipAgentMode
			? who.via.grantId
			: undefined;
	let pending: { id: string } | undefined;

	try {
		// A transaction is not typed as `Db`, but it carries the same query API
		// every data function uses, which is all an operation is handed.
		const output = await db.transaction(async (raw) => {
			const tx = raw as unknown as Db;
			const txCtx = { ...ctx, db: tx };
			// Decided once for every caller that has a mode: a principal and an
			// agent read the same `current` and the same mode, and differ only in
			// what `confirm` means for them.
			if (who.kind === 'service' || grantId) {
				const current = op.current ? await op.current(txCtx, input) : undefined;
				let mode = typeof op.agent === 'function' ? op.agent(input, current) : op.agent;
				if (mode === 'never') throw new OpError('forbidden');
				// A principal has no person to ask, so review never applies to it.
				if (
					mode === 'allowed' &&
					grantId &&
					op.review?.when(input, current) &&
					(await reviewedTypes(tx)).includes(op.review.type)
				) {
					mode = 'confirm';
				}
				if (who.kind === 'service') {
					// What would wait for an agent's person needs the strong scope
					// instead: there is no person to ask, and no pending action is made.
					const required = mode === 'confirm' ? op.strongScope : op.scope;
					if (!required) throw new OpError('forbidden');
					if (!who.scopes.includes(required)) throw new OpError('forbidden', { scope: required });
				} else if (mode === 'confirm') {
					// Committed with the transaction, and the error thrown after it:
					// thrown here, it would roll the pending action back.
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
		// An id that names nothing (23503) or a row still referenced (23001, an
		// explicit RESTRICT): the caller's mistake, said as one. Agents send ids
		// they made up, and a database message is no answer to give them.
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

/**
 * The person, read per call, never carried by the token or the session: one
 * disabled through SCIM or demoted at sign-in is refused on the next call.
 */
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
	// Read per call as the person is, from the grant the agent acts through, so
	// every transport and a confirmed pending action are capped alike.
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

/**
 * The principal, read per call as a person is: disabled, or a scope taken
 * away, is refused on the next call rather than at the token's expiry. It acts
 * with what both its token and its current grant allow, so an empty set may do
 * nothing. Which scope the call needs is decided later, in the transaction,
 * because a mode that would ask an agent's person needs the strong one; one
 * holding neither scope is refused here, before anything is read.
 */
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
	// A person's judgement (no scope at all) is not a principal's to make.
	if (op.scope === null) throw new OpError('forbidden');
	// Refused before the transaction when it holds neither scope the call could
	// need: `current` locks a row and answers `not_found` or `conflict`, which
	// would tell a principal with no business here which ids exist.
	const strong = op.strongScope;
	if (!scopes.includes(op.scope) && !(strong && scopes.includes(strong))) {
		throw new OpError('forbidden', { scope: op.scope });
	}
	return { ...actor, scopes };
}

/**
 * The reason a transport words, from the Zod issue: a bound by what it bounds,
 * or the one a refinement names in its `params` (`textField`'s NUL).
 */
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
