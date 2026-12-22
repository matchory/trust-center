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

/** Carries no role: the runner reads it on every call, so a demotion applies at once. */
export type StaffActor = {
	kind: 'staff';
	staffId: string;
	via: { kind: 'console' } | { kind: 'oauth'; grantId: string; clientHost: string };
};

/** The runner intersects `tokenScopes` with the principal's current scopes. */
export type ServiceActor = {
	kind: 'service';
	principalId: string;
	credentialId: string;
	tokenScopes: readonly Scope[];
};

export type Actor = StaffActor | ServiceActor;

export type Confirmation = {
	confirmedVia: ConfirmedVia;
	confirmedBy: string;
	pendingActionId: string;
};

export interface OpContext {
	db: Db;
	actor: (StaffActor & { role: Role }) | (ServiceActor & { scopes: readonly Scope[] });
	now: Date;
	locale: string;
	confirmation?: Confirmation;
	ip?: string;
	ua?: string;
	/** Deletes the objects once the outermost transaction commits, never inside it. */
	discard: (keys: readonly string[]) => void;
}

export interface OperationDefinition<I extends z.ZodType, O extends z.ZodType, C> {
	/** Permanent: transports derive public names from it. */
	name: string;
	title: string;
	summary: string;
	role: Role;
	/** `null` for a person's judgement, which no service principal may make. */
	scope: Scope | null;
	/** Needed instead of `scope` where an agent's call would wait for its person. */
	strongScope?: Scope;
	readOnly?: boolean;
	destructive?: boolean;
	agent: AgentMode | ((input: z.infer<I>, current: C) => AgentMode);
	review?: { type: ReviewType; when: (input: z.infer<I>, current: C) => boolean };
	/** Must lock the row it reads: the mode is decided from it before `run` writes. */
	current?: (ctx: OpContext, input: z.infer<I>) => Promise<C>;
	describe?: (input: z.infer<I>, current: C, locale: Locale) => string;
	/** Must carry the version of the row `describe` read, so a stale confirmation fails. */
	pin?: (input: z.infer<I>, current: C) => z.infer<I>;
	uniqueField?: string;
	/** Keyed by the constraint's name in the migration. */
	foreignKeyFields?: Record<string, string>;
	input: I;
	/**
	 * Refused before parsing: the schema drops an unknown key, and the call would report success. Not
	 * `never()` in `input`: it publishes `{ not: {} }`, which some clients reject.
	 */
	replaced?: Record<string, string>;
	output: O;
	run: (ctx: OpContext, input: z.infer<I>) => Promise<z.infer<O>>;
}

export type Operation<
	I extends z.ZodType = z.ZodType,
	O extends z.ZodType = z.ZodType,
	C = unknown
> = OperationDefinition<I, O, C>;

/** `any`, not `unknown`: these functions take the input as a parameter. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyOperation = OperationDefinition<any, any, any>;

const NAME = /^[a-z_]+\.[a-z_]+$/;

export function defineOperation<I extends z.ZodType, O extends z.ZodType, C = unknown>(
	def: OperationDefinition<I, O, C>
): Operation<I, O, C> {
	if (!NAME.test(def.name)) {
		throw new Error(`operation name ${JSON.stringify(def.name)} must match ${NAME}`);
	}
	if (def.review && !(def.describe && def.pin)) {
		throw new Error(`operation ${def.name} has a review setting without describe and pin`);
	}
	return def;
}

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

export function actorColumns(actor: Actor): {
	staffId: string | null;
	servicePrincipalId: string | null;
} {
	return actor.kind === 'service'
		? { staffId: null, servicePrincipalId: actor.principalId }
		: { staffId: actor.staffId, servicePrincipalId: null };
}

export function requireStaffId(actor: Actor): string {
	if (actor.kind !== 'staff') throw new OpError('forbidden');
	return actor.staffId;
}
