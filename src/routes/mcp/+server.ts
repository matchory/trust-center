import {
	createMcpHandler,
	isLegacyRequest,
	readRequestBody,
	WebStandardStreamableHTTPServerTransport
} from '@modelcontextprotocol/server';
import { eq } from 'drizzle-orm';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffUser } from '#lib/server/db/schema/index.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { mcpMaxBodyBytes } from '#lib/server/mcp/limits.ts';
import { buildMcpServer } from '#lib/server/mcp/server.ts';
import { OAuthError } from '#lib/server/oauth/errors.ts';
import {
	recordTokenRefusal,
	verifyAccessToken,
	type GrantCaller
} from '#lib/server/oauth/tokens.ts';
import type { Role } from '#lib/server/ops/define.ts';
import { lowerRole } from '#lib/server/ops/run.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

/**
 * A 401 that tells the client where to start (RFC 9728 §5.1, and MCP's
 * authorization flow): the protected-resource metadata names this server as
 * the one that issues tokens for `/mcp`.
 */
function unauthorized(error?: string): Response {
	const { baseUrl } = getConfig();
	const challenge = [`resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`];
	if (error) challenge.unshift(`error="${error}"`);
	return new Response(JSON.stringify({ error: error ?? 'unauthorized' }), {
		status: 401,
		headers: {
			...NO_STORE,
			'content-type': 'application/json',
			'www-authenticate': `Bearer ${challenge.join(', ')}`
		}
	});
}

/** A refusal in the transport's own shape, for a body it is never handed. */
function rpcError(status: number, code: number, message: string): Response {
	return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }), {
		status,
		headers: { ...NO_STORE, 'content-type': 'application/json' }
	});
}

/**
 * MCP over Streamable HTTP, stateless (operations spec §Transports): every
 * request carries its token, is checked on its own, and is answered by a
 * server built for it. No session id, so any replica can answer any request.
 * Without a session there is no channel for a server-initiated elicitation,
 * so a publish an agent asks for is confirmed in the console.
 */
export const POST: RequestHandler = async (event) => {
	const { request } = event;
	const config = getConfig();
	const db = getDb();

	const header = request.headers.get('authorization') ?? '';
	const bearer = /^Bearer ([^ ]+)$/i.exec(header)?.[1];
	if (!bearer) return unauthorized();

	const caller = {
		ip: clientIp(event) ?? undefined,
		ua: request.headers.get('user-agent') ?? undefined
	};
	let who: GrantCaller;
	try {
		const verified = await verifyAccessToken(db, bearer, `${config.baseUrl}/mcp`);
		// A principal's resource is only ever `/api/v2`, so its token already fails
		// the resource check in `verifyAccessToken`: this is the second of two locks, so that no
		// later change to either alone lets a principal act through MCP.
		if (verified.kind !== 'grant') return unauthorized('invalid_token');
		who = verified;
	} catch (cause) {
		if (!(cause instanceof OAuthError)) throw cause;
		await recordTokenRefusal(db, { kind: 'access', token: bearer, cause, caller });
		return unauthorized('invalid_token');
	}

	// Read here, once, and handed to the transport parsed: it answers a batch of
	// up to a hundred messages in one request, and the limit is on calls, so each
	// message has to be counted before any of them runs. The transport's own
	// answers for a body it would not have taken are kept.
	const body = await readRequestBody(request, mcpMaxBodyBytes(config.maxUploadBytes));
	if (body.tooLarge) return rpcError(413, -32000, 'Payload Too Large');
	let message: unknown;
	let malformed = false;
	try {
		message = JSON.parse(body.text);
	} catch {
		malformed = true;
	}

	const limited = await consumeRateLimit(db, {
		key: rateLimitKey('mcp:grant', who.grantId),
		limit: config.mcp.rateLimitPerMinute,
		windowSeconds: 60,
		cost: Array.isArray(message) ? Math.max(1, message.length) : 1
	});
	if (!limited.allowed) {
		return new Response(JSON.stringify({ error: 'rate_limited' }), {
			status: 429,
			headers: {
				...NO_STORE,
				'content-type': 'application/json',
				'retry-after': String(limited.retryAfterSeconds)
			}
		});
	}
	if (malformed) return rpcError(400, -32700, 'Parse error: Invalid JSON');

	// The role for the tool list, capped by the consent as `runOperation` caps
	// it again on every call.
	const [person] = await db
		.select({ role: staffUser.role, disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.where(eq(staffUser.id, who.staffId));
	if (!person || person.disabledAt) {
		const cause = new OAuthError('invalid_token', 'person disabled');
		await recordTokenRefusal(db, { kind: 'access', token: bearer, cause, caller });
		return unauthorized('invalid_token');
	}

	const server = buildMcpServer({
		db,
		actor: {
			kind: 'staff',
			staffId: who.staffId,
			role: lowerRole(person.role as Role, who.consentedRole),
			via: { kind: 'oauth', grantId: who.grantId, clientHost: who.clientHost }
		},
		locale: config.defaultLocale,
		ip: caller.ip,
		ua: caller.ua
	});
	const response = (await isLegacyRequest(request, message))
		? await legacy(server, request, message, config.maxUploadBytes)
		: await modern(server, request, message);
	response.headers.set('cache-control', 'no-store');
	return response;
};

/**
 * A 2025-era message (no per-request protocol envelope): the stateless
 * transport, answering in JSON, as before 2026-07-28 existed. The SDK's own
 * fallback for this era would answer over SSE, which these clients were never
 * sent.
 */
async function legacy(
	server: ReturnType<typeof buildMcpServer>,
	request: Request,
	message: unknown,
	maxUploadBytes: number
): Promise<Response> {
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
		// An upload is base64 in the body; see mcpMaxBodyBytes.
		maxRequestBodySize: mcpMaxBodyBytes(maxUploadBytes)
	});
	await server.connect(transport);
	return transport.handleRequest(request, { parsedBody: message });
}

/**
 * A 2026-07-28 message, which carries its protocol version, client and
 * capabilities with it and needs no `initialize`. The SDK's per-request
 * handler serves it from the same server and makes the transport's
 * content-type check; the body was read above, under the same limit, and the
 * handler applies none to a body it is handed.
 *
 * Always JSON, as the legacy transport is. Left to switch to SSE when a
 * handler sends anything before its result, `fetch` would return with the
 * stream open and the call still running, and closing the handler would end
 * the stream under a write that then commits with no answer to the agent.
 * In JSON mode the answer is whole when `fetch` returns, so closing is safe.
 */
async function modern(
	server: ReturnType<typeof buildMcpServer>,
	request: Request,
	message: unknown
): Promise<Response> {
	const handler = createMcpHandler(() => server, {
		legacy: 'reject',
		responseMode: 'json',
		logger: QUIET_JSON_MODE,
		// Where the legacy transport reports what it refused.
		onerror: (error) => server.onerror?.(error)
	});
	try {
		return await handler.fetch(request, { parsedBody: message });
	} finally {
		await handler.close();
	}
}

/**
 * The handler warns on every construction that JSON mode drops what a call
 * sends before its result. Built once per request, that is a line per call
 * for a choice made once, here; every other diagnostic still reaches the log.
 */
const QUIET_JSON_MODE = {
	debug: () => {},
	warn: (...args: unknown[]) => {
		if (typeof args[0] === 'string' && args[0].startsWith("responseMode: 'json'")) return;
		console.warn(...args);
	}
};

/** No server-initiated stream without a session: GET and DELETE are not offered. */
export const GET: RequestHandler = () =>
	new Response(null, { status: 405, headers: { ...NO_STORE, allow: 'POST' } });
export const DELETE = GET;
