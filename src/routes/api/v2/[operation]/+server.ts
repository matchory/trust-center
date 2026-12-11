import { eq } from 'drizzle-orm';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { staffUser } from '#lib/server/db/schema/index.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { mcpMaxBodyBytes } from '#lib/server/mcp/limits.ts';
import { OAuthError } from '#lib/server/oauth/errors.ts';
import { recordTokenRefusal, verifyAccessToken } from '#lib/server/oauth/tokens.ts';
import { getOperation } from '#lib/server/ops/index.ts';
import { OpError } from '#lib/server/ops/errors.ts';
import { OP_ERROR_STATUS } from '#lib/server/ops/http.ts';
import { runOperation } from '#lib/server/ops/run.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

/**
 * Every answer is built here and says `no-store`: the portal's `/api` subtree
 * is cacheable, and an authenticated answer must never inherit that.
 */
function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'cache-control': 'no-store', 'content-type': 'application/json', ...headers }
	});
}

/** A 401 naming where to start (RFC 9728 §5.1), as `/mcp`'s does. */
function unauthorized(error?: string): Response {
	const { baseUrl } = getConfig();
	const challenge = [`resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/api/v2"`];
	if (error) challenge.unshift(`error="${error}"`);
	return json({ error: error ?? 'unauthorized' }, 401, {
		'www-authenticate': `Bearer ${challenge.join(', ')}`
	});
}

/**
 * The JSON API (operations spec §Transports): `POST /api/v2/<operation>` with
 * the operation's input as the body, for a person's agent holding a token for
 * this resource. Every call goes through `runOperation`, the runner the
 * console and MCP use, so the role, the agent mode and the audit event are
 * theirs, and an operation exists here exactly when it exists there.
 */
export const POST: RequestHandler = async (event) => {
	const { request, params } = event;
	const config = getConfig();
	const db = getDb();

	const bearer = /^Bearer ([^ ]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
	if (!bearer) return unauthorized();

	const caller = {
		ip: clientIp(event) ?? undefined,
		ua: request.headers.get('user-agent') ?? undefined
	};
	let who: Awaited<ReturnType<typeof verifyAccessToken>>;
	try {
		who = await verifyAccessToken(db, bearer, `${config.baseUrl}/api/v2`);
	} catch (cause) {
		if (!(cause instanceof OAuthError)) throw cause;
		await recordTokenRefusal(db, { kind: 'access', token: bearer, cause, caller });
		return unauthorized('invalid_token');
	}

	// The same allowance as `/mcp`, in its own bucket. A grant is for one
	// resource, so no grant draws on both.
	const limited = await consumeRateLimit(db, {
		key: rateLimitKey('api2:grant', who.grantId),
		limit: config.mcp.rateLimitPerMinute,
		windowSeconds: 60
	});
	if (!limited.allowed) return json({ error: 'rate_limited' }, 429, { 'retry-after': '60' });

	// Disabled is a dead token, as at `/mcp`; the runner reads the person again.
	const [person] = await db
		.select({ disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.where(eq(staffUser.id, who.staffId));
	if (!person || person.disabledAt) {
		const cause = new OAuthError('invalid_token', 'person disabled');
		await recordTokenRefusal(db, { kind: 'access', token: bearer, cause, caller });
		return unauthorized('invalid_token');
	}

	const op = getOperation(params.operation);
	if (!op) return json(new OpError('not_found', { detail: 'no such operation' }).toJSON(), 404);

	const mediaType = (request.headers.get('content-type') ?? '').split(';')[0]!.trim();
	if (mediaType.toLowerCase() !== 'application/json') {
		return json({ error: 'unsupported_media_type', detail: 'send application/json' }, 415);
	}
	// The same ceiling as `/mcp`: an upload is base64 in the body.
	const body = await request.arrayBuffer();
	if (body.byteLength > mcpMaxBodyBytes(config.maxUploadBytes)) {
		return json({ error: 'payload_too_large' }, 413);
	}
	let input: unknown;
	try {
		input = body.byteLength === 0 ? {} : JSON.parse(new TextDecoder().decode(body));
	} catch {
		return json(new OpError('invalid', { detail: 'the body is not JSON' }).toJSON(), 400);
	}

	const actor = {
		staffId: who.staffId,
		via: { kind: 'oauth' as const, grantId: who.grantId, clientHost: who.clientHost }
	};
	const { ip, ua } = caller;
	try {
		const output = await runOperation(op, actor, input, {
			db,
			locale: config.defaultLocale,
			ip,
			ua
		});
		return json(output, 200);
	} catch (cause) {
		if (!(cause instanceof OpError)) throw cause;
		// Audited as MCP's are: an agent reaching for what its person may not
		// do is a confused agent or a probe, and either is worth seeing.
		if (cause.code === 'forbidden') {
			await recordEvent(db, {
				action: 'api_v2.call_refused',
				actor: {
					type: 'staff',
					id: who.staffId,
					via: { grantId: who.grantId, clientHost: who.clientHost }
				},
				subjectType: 'oauth_grant',
				subjectId: who.grantId,
				ip,
				ua,
				meta: { operation: op.name, clientHost: who.clientHost }
			});
		}
		return json(cause.toJSON(), OP_ERROR_STATUS[cause.code]);
	}
};

/** Every operation is a POST, read-only ones included: the input is a body. */
export const GET: RequestHandler = () =>
	json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
