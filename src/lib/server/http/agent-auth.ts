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

export type AgentResource = 'mcp' | 'api';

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

export function agentResourceUrl(resource: AgentResource): string {
	return `${getConfig().baseUrl}${RESOURCE_PATH[resource]}`;
}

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

export function recordAgentTokenRefusal(
	db: Db,
	input: { token: string; cause: OAuthError; caller?: TokenCaller }
): Promise<void> {
	return isPrincipalToken(input.token)
		? recordPrincipalTokenRefusal(db, input)
		: recordTokenRefusal(db, { kind: 'access', ...input });
}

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

/** Charged before the body is read or a scope checked, so refused calls are throttled too. */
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
		verified = await verifyAgentToken(db, bearer, agentResourceUrl(resource));
	} catch (cause) {
		if (!(cause instanceof OAuthError)) throw cause;
		await recordAgentTokenRefusal(db, { token: bearer, cause, caller });
		return { refused: 'invalid_token' };
	}
	// A second lock beside the resource check, so no change to one lets principals act through MCP.
	if (resource === 'mcp' && verified.kind !== 'grant') return { refused: 'invalid_token' };

	const limited = await chargeAgent(db, verified, resource);
	if (!limited.allowed) {
		return { refused: 'rate_limited', retryAfterSeconds: limited.retryAfterSeconds };
	}

	if (verified.kind === 'service') return { who: verified, caller };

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
