import type { z } from 'zod';
import type { AuditActor } from '../audit';
import type { StaffRole } from '../auth/roles';
import type { Db } from '../db';
import type { ConfirmedVia } from '../db/schema';
import type { Scope } from '../../scopes';
import { OpError } from './errors';
import type { ReviewType } from './review';
import type { Locale } from './sentences';

export type Role = StaffRole;
export type AgentMode = 'allowed' | 'confirm' | 'never';

/**
 * A person acting, and how (operations spec §Operations). The role is not part
 * of it: the runner reads it from `staff_user` on every call, so a demotion
 * or a disabling takes effect on the next call whatever the caller holds.
 */
export type StaffActor = {
	kind: 'staff';
	staffId: string;
	via: { kind: 'console' } | { kind: 'oauth'; grantId: string; clientHost: string };
};

/**
 * A service principal acting on its own account (S1b). `tokenScopes` is what
 * its token was issued for; the runner reads the principal's own scopes fresh
 * on every call and acts on the intersection, so a scope removed while a token
 * is live is gone on the next call.
 */
export type ServiceActor = {
	kind: 'service';
	principalId: string;
	credentialId: string;
	tokenScopes: readonly Scope[];
};

export type Actor = StaffActor | ServiceActor;

/**
 * What a confirmed pending action adds to the operation's audit event.
 * `confirmedBy` need not be the event's actor: an admin may confirm anyone's.
 */
export type Confirmation = {
	confirmedVia: ConfirmedVia;
	confirmedBy: string;
	pendingActionId: string;
};

export interface OpContext {
	/** The transaction the operation runs in. */
	db: Db;
	actor: (StaffActor & { role: Role }) | (ServiceActor & { scopes: readonly Scope[] });
	now: Date;
	locale: string;
	/** Set when a person confirmed an agent's pending action, for the audit meta. */
	confirmation?: Confirmation;
	/**
	 * The calling transport's address and user agent, for the audit event: the
	 * browser's in the console, the agent's client's through OAuth (spec §Audit
	 * attribution).
	 */
	ip?: string;
	ua?: string;
	/**
	 * Hands over the storage keys of rows the operation removed. Their objects
	 * are deleted once the outermost transaction has committed, never inside
	 * it: a failure after an object is gone would leave its row naming nothing.
	 */
	discard: (keys: readonly string[]) => void;
}

export interface OperationDefinition<I extends z.ZodType, O extends z.ZodType, C> {
	/** `<type>.<verb>`; the MCP tool is the name with `_` for `.`. Permanent. */
	name: string;
	/**
	 * The label a person reads in an agent's client and in the API reference:
	 * sentence case, a verb first, the object singular where the operation acts
	 * on one row ("Create document category"). Clients fall back to the name
	 * without one, which reads as "Document categories create".
	 */
	title: string;
	/** One sentence; it is the tool description an agent reads. */
	summary: string;
	/** The minimum role, matching the console exactly (spec §Operations). */
	role: Role;
	/**
	 * The scope a service principal needs to call it; `null` means none may
	 * (a person's judgement: marking reviewed, approving auto-send).
	 */
	scope: Scope | null;
	/**
	 * The scope a call needs when `agent` evaluates to `confirm`. A service
	 * principal has no person to ask, so what would wait for one needs the
	 * stronger scope instead.
	 */
	strongScope?: Scope;
	readOnly?: boolean;
	destructive?: boolean;
	/** What an agent may do: run it, ask its person first, or never. */
	agent: AgentMode | ((input: z.infer<I>, current: C) => AgentMode);
	/** With `type` under review, an agent's allowed call for which `when` holds waits instead. */
	review?: { type: ReviewType; when: (input: z.infer<I>, current: C) => boolean };
	/** The state `agent` and `describe` need, read before the mode is decided. */
	current?: (ctx: OpContext, input: z.infer<I>) => Promise<C>;
	/** The pending action's description in `locale`, as the person will read it. */
	describe?: (input: z.infer<I>, current: C, locale: Locale) => string;
	/**
	 * The input a pending action stores, when the server adds to what the
	 * agent sent: the version of the row `describe` read, so that confirming a
	 * description the row no longer matches fails as stale. It must parse with
	 * `input`, because confirming runs it through the same schema.
	 */
	pin?: (input: z.infer<I>, current: C) => z.infer<I>;
	/** The input field a unique violation is reported on, as a `conflict`. */
	uniqueField?: string;
	/**
	 * The input field a missing foreign-key target (23503) is reported on, by
	 * the constraint's name as the migration wrote it, so the console marks the
	 * field that named the missing row rather than the form's fallback.
	 */
	foreignKeyFields?: Record<string, string>;
	input: I;
	/**
	 * Input fields an earlier version took and a later one replaced, with what
	 * to send instead. A call naming one is refused as `invalid` on that field
	 * before the input is parsed: the schema drops an unknown key, and the call
	 * would be answered as done with what it meant to set left as it was. They
	 * live here, not in `input`, because a `never()` field publishes `{ not: {} }`,
	 * which some clients and generators reject. Nor is `input` loosened to catch
	 * them: a stored pending request that still carries one must parse without
	 * it, so that `dropsAny` finds it outdated.
	 */
	replaced?: Record<string, string>;
	output: O;
	/** The business logic. It writes its own audit event, with `actorToAudit`. */
	run: (ctx: OpContext, input: z.infer<I>) => Promise<z.infer<O>>;
}

export type Operation<
	I extends z.ZodType = z.ZodType,
	O extends z.ZodType = z.ZodType,
	C = unknown
> = OperationDefinition<I, O, C>;

/**
 * Any operation, for the registry and the runner, which hold operations of
 * every input type. `any` rather than `unknown` because `agent`, `current`,
 * `describe` and `run` take the input as a parameter, and a function of a
 * specific input is not a function of `unknown`: the runner parses the input
 * with the operation's own schema before handing it to any of them, which is
 * what makes the widening safe.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyOperation = OperationDefinition<any, any, any>;

/** `<type>.<verb>`, lower case and underscores: a tool name and a route segment both. */
const NAME = /^[a-z_]+\.[a-z_]+$/;

export function defineOperation<I extends z.ZodType, O extends z.ZodType, C = unknown>(
	def: OperationDefinition<I, O, C>
): Operation<I, O, C> {
	if (!NAME.test(def.name)) {
		throw new Error(`operation name ${JSON.stringify(def.name)} must match ${NAME}`);
	}
	// A waiting call is confirmed from its sentence, and a stale confirmation must fail.
	if (def.review && !(def.describe && def.pin)) {
		throw new Error(`operation ${def.name} has a review setting without describe and pin`);
	}
	return def;
}

/**
 * The audit actor for an operation's event: the person, with the agent beside
 * them when one acted (spec §Audit attribution), or the service principal with
 * the credential its token came from.
 */
export function actorToAudit(actor: Actor): AuditActor {
	if (actor.kind === 'service') {
		return { type: 'service', id: actor.principalId, credentialId: actor.credentialId };
	}
	return actor.via.kind === 'oauth'
		? {
				type: 'staff',
				id: actor.staffId,
				via: { grantId: actor.via.grantId, clientHost: actor.via.clientHost }
			}
		: { type: 'staff', id: actor.staffId };
}

/** The who-did-it columns a row an operation writes carries: one or the other. */
export function actorColumns(actor: Actor): {
	staffId: string | null;
	servicePrincipalId: string | null;
} {
	return actor.kind === 'service'
		? { staffId: null, servicePrincipalId: actor.principalId }
		: { staffId: actor.staffId, servicePrincipalId: null };
}

/**
 * The person, for a write that records a person's judgement (a review, an
 * approval to send). Such operations have no scope, so the runner never lets a
 * principal reach them; this keeps a principal's id out of a staff column even
 * if one did.
 */
export function requireStaffId(actor: Actor): string {
	if (actor.kind !== 'staff') throw new OpError('forbidden');
	return actor.staffId;
}
