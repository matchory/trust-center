import {
	createMcpHandler,
	isLegacyRequest,
	readRequestBody,
	WebStandardStreamableHTTPServerTransport
} from '@modelcontextprotocol/server';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { authenticateAgent, chargeAgent } from '#lib/server/http/agent-auth.ts';
import { mcpMaxBodyBytes } from '#lib/server/mcp/limits.ts';
import { buildMcpServer } from '#lib/server/mcp/server.ts';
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

function rateLimited(retryAfterSeconds: number): Response {
	return new Response(JSON.stringify({ error: 'rate_limited' }), {
		status: 429,
		headers: {
			...NO_STORE,
			'content-type': 'application/json',
			'retry-after': String(retryAfterSeconds)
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

	const authenticated = await authenticateAgent(event, 'mcp');
	if ('refused' in authenticated) {
		if (authenticated.refused === 'rate_limited')
			return rateLimited(authenticated.retryAfterSeconds);
		return unauthorized(authenticated.refused === 'invalid_token' ? 'invalid_token' : undefined);
	}
	const { who, caller } = authenticated;

	// The transport accepts a batch, and each message must count before any runs.
	const body = await readRequestBody(request, mcpMaxBodyBytes(config.maxUploadBytes));
	if (body.tooLarge) return rpcError(413, -32000, 'Payload Too Large');
	let message: unknown;
	try {
		message = JSON.parse(body.text);
	} catch {
		return rpcError(400, -32700, 'Parse error: Invalid JSON');
	}
	if (Array.isArray(message) && message.length > 1) {
		const limited = await chargeAgent(db, who, 'mcp', message.length - 1);
		if (!limited.allowed) return rateLimited(limited.retryAfterSeconds);
	}

	const server = buildMcpServer({
		db,
		actor: {
			kind: 'staff',
			staffId: who.staffId,
			role: who.role,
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
