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

function rpcError(status: number, code: number, message: string): Response {
	return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }), {
		status,
		headers: { ...NO_STORE, 'content-type': 'application/json' }
	});
}

// Stateless: with no session there is no elicitation, so confirmations happen in the console.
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
		// A second lock beside the resource check, so no change to one lets principals act through MCP.
		if (verified.kind !== 'grant') return unauthorized('invalid_token');
		who = verified;
	} catch (cause) {
		if (!(cause instanceof OAuthError)) throw cause;
		await recordTokenRefusal(db, { kind: 'access', token: bearer, cause, caller });
		return unauthorized('invalid_token');
	}

	// The transport accepts a batch, and each message must count before any runs.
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

/** The SDK's own fallback would answer over SSE, which these older clients do not expect. */
async function legacy(
	server: ReturnType<typeof buildMcpServer>,
	request: Request,
	message: unknown,
	maxUploadBytes: number
): Promise<Response> {
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
		maxRequestBodySize: mcpMaxBodyBytes(maxUploadBytes)
	});
	await server.connect(transport);
	return transport.handleRequest(request, { parsedBody: message });
}

// Always JSON: over SSE, `fetch` returns while the call still runs, and closing the handler would
// cut off the answer to a write that then commits.
async function modern(
	server: ReturnType<typeof buildMcpServer>,
	request: Request,
	message: unknown
): Promise<Response> {
	const handler = createMcpHandler(() => server, {
		legacy: 'reject',
		responseMode: 'json',
		logger: QUIET_JSON_MODE,
		onerror: (error) => server.onerror?.(error)
	});
	try {
		return await handler.fetch(request, { parsedBody: message });
	} finally {
		await handler.close();
	}
}

/** Built per request, the handler would log this warning on every call. */
const QUIET_JSON_MODE = {
	debug: () => {},
	warn: (...args: unknown[]) => {
		if (typeof args[0] === 'string' && args[0].startsWith("responseMode: 'json'")) return;
		console.warn(...args);
	}
};

export const GET: RequestHandler = () =>
	new Response(null, { status: 405, headers: { ...NO_STORE, allow: 'POST' } });
export const DELETE = GET;
