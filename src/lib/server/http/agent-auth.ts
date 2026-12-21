import type { RequestEvent } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { lowerRole, type StaffRole } from '../auth/roles';
import { getConfig } from '../config/index';
import type { Db } from '../db';
import { getDb } from '../db/instance';
import { staffUser } from '../db/schema/index';
import { OAuthError } from '../oauth/errors';
import {
	recordTokenRefusal,
	verifyAccessToken,
	type GrantCaller,
	type TokenCaller
} from '../oauth/tokens';
import { consumeRateLimit, rateLimitKey, type RateLimitResult } from '../ratelimit';
import {
	isPrincipalToken,
	recordPrincipalTokenRefusal,
	verifyPrincipalToken,
	type ServiceCaller
} from '../service-principals/tokens';
import { bearerToken } from './bearer';
import { clientIp } from './client-ip';

/** The two resources an agent's bearer token is presented to. */
export type AgentResource = 'mcp' | 'api';

/**
 * Who calls: a person's agent, acting with the lower of the role its person
 * holds now and the one they consented to, or an API client. The operation
 * runner reads both again on every call; the role here is for what MCP lists.
 */
export type Agent = GrantAgent | ServiceCaller;
export type GrantAgent = GrantCaller & { role: StaffRole };

export type AgentRefusal =
	| { refused: 'unauthorized' }
	| { refused: 'invalid_token' }
	| { refused: 'rate_limited'; retryAfterSeconds: number };

export interface AuthenticatedAgent<Who extends Agent = Agent> {
	who: Who;
	caller: TokenCaller;
}

type AgentRequest = Pick<RequestEvent, 'request' | 'getClientAddress'>;

const RESOURCE_PATH: Record<AgentResource, string> = { mcp: '/mcp', api: '/api/v2' };

/**
 * Who a bearer token acts for at `resource`. The prefix picks the one table it
 * is looked up in: a principal's (`tct_`, `tcb_`) is never read against
 * `oauth_token`, and no other token against the principal's tables.
 */
export function verifyAgentToken(
	db: Db,
	token: string,
	resource: string,
	opts: { now?: Date } = {}
): Promise<GrantCaller | ServiceCaller> {
	return isPrincipalToken(token)
		? verifyPrincipalToken(db, token, resource, opts.now ?? new Date())
		: verifyAccessToken(db, token, resource, opts);
}

/** The refusal of a bearer token, recorded against whichever kind of caller it names. */
export function recordAgentTokenRefusal(
	db: Db,
	input: { token: string; cause: OAuthError; caller?: TokenCaller }
): Promise<void> {
	return isPrincipalToken(input.token)
		? recordPrincipalTokenRefusal(db, input)
		: recordTokenRefusal(db, { kind: 'access', ...input });
}

/**
 * Spends `cost` of the caller's allowance at `resource`. One allowance per
 * caller, not per token: a client's content calls, activity polls and facts
 * draw on the same bucket, and so do the messages of one MCP batch.
 */
export function chargeAgent(
	db: Db,
	who: GrantCaller | ServiceCaller,
	resource: AgentResource,
	cost = 1
): Promise<RateLimitResult> {
	const config = getConfig();
	const key =
		who.kind === 'service'
			? rateLimitKey('api2:service', who.principalId)
			: rateLimitKey(resource === 'mcp' ? 'mcp:grant' : 'api2:grant', who.grantId);
	const limit = resource === 'mcp' ? config.mcp.rateLimitPerMinute : config.apiRateLimitPerMinute;
	return consumeRateLimit(db, { key, limit, windowSeconds: 60, cost });
}

/**
 * The one way an agent's request is let in, at `/mcp` and at `/api/v2` alike:
 * the bearer token, the caller's allowance, then the person behind a grant.
 * The allowance is spent before any body is read and before any scope or role
 * is checked, so a caller sending what it may not, or more than it may, is
 * throttled too.
 *
 * Each transport answers a refusal in its own shape.
 */
export async function authenticateAgent(
	event: AgentRequest,
	resource: 'mcp'
): Promise<AuthenticatedAgent<GrantAgent> | AgentRefusal>;
export async function authenticateAgent(
	event: AgentRequest,
	resource: AgentResource
): Promise<AuthenticatedAgent | AgentRefusal>;
export async function authenticateAgent(
	event: AgentRequest,
	resource: AgentResource
): Promise<AuthenticatedAgent | AgentRefusal> {
	const db = getDb();
	const bearer = bearerToken(event.request.headers.get('authorization'));
	if (!bearer) return { refused: 'unauthorized' };

	const caller = {
		ip: clientIp(event) ?? undefined,
		ua: event.request.headers.get('user-agent') ?? undefined
	};
	let verified: GrantCaller | ServiceCaller;
	try {
		verified = await verifyAgentToken(
			db,
			bearer,
			`${getConfig().baseUrl}${RESOURCE_PATH[resource]}`
		);
	} catch (cause) {
		if (!(cause instanceof OAuthError)) throw cause;
		await recordAgentTokenRefusal(db, { token: bearer, cause, caller });
		return { refused: 'invalid_token' };
	}
	// A principal's resource is only ever `/api/v2`, so its token has already
	// failed the resource check: this is the second of two locks, so that no
	// later change to either alone lets a principal act through MCP.
	if (resource === 'mcp' && verified.kind !== 'grant') return { refused: 'invalid_token' };

	const limited = await chargeAgent(db, verified, resource);
	if (!limited.allowed) {
		return { refused: 'rate_limited', retryAfterSeconds: limited.retryAfterSeconds };
	}

	if (verified.kind === 'service') return { who: verified, caller };

	// Disabled is a dead token. A principal has no person: verifying its token
	// has already refused a disabled one.
	const [person] = await db
		.select({ role: staffUser.role, disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.where(eq(staffUser.id, verified.staffId));
	if (!person || person.disabledAt) {
		const cause = new OAuthError('invalid_token', 'person disabled');
		await recordAgentTokenRefusal(db, { token: bearer, cause, caller });
		return { refused: 'invalid_token' };
	}

	return {
		who: { ...verified, role: lowerRole(person.role as StaffRole, verified.consentedRole) },
		caller
	};
}
