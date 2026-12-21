import type { RequestEvent } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { recordEvent } from '../audit/index';
import { getConfig } from '../config/index';
import { getDb } from '../db/instance';
import { staffUser } from '../db/schema/index';
import { OAuthError } from '../oauth/errors';
import { recordTokenRefusal } from '../oauth/tokens';
import { getOperation } from '../ops/index';
import { OpError } from '../ops/errors';
import { runOperation } from '../ops/run';
import { authenticateApi } from './authenticate';
import { matchRoute } from './bindings';
import { decodeRequest, etagOf } from './decode';
import { opProblem, routeProblem } from './problem';
import { insufficientScope, json, problemResponse, unauthorized } from './respond';

const PREFIX = '/api/v2';

/**
 * The path below `/api/v2`, read from the URL as written, each segment decoded
 * on its own. The router's own parameter is decoded whole, which would make an
 * escaped slash a separator; here a segment holding one names no route, and
 * neither does a broken escape.
 */
function routePath(pathname: string): string | null {
	const rest = pathname.slice(PREFIX.length);
	if (!rest.startsWith('/')) return null;
	let segments: string[];
	try {
		segments = rest.slice(1).split('/').map(decodeURIComponent);
	} catch {
		return null;
	}
	if (segments.some((segment) => segment.includes('/'))) return null;
	return `/${segments.join('/')}`;
}

/**
 * The REST API: a path and a method name an operation (`bindings.ts`), and
 * the request becomes its input (`decode.ts`). Every call goes through
 * `runOperation`, the runner the console and MCP use, so the role, the agent
 * mode and the audit event are theirs.
 */
export async function handleRest(event: RequestEvent): Promise<Response> {
	const { request } = event;
	const config = getConfig();
	const db = getDb();

	const authenticated = await authenticateApi(db, event);
	if (authenticated instanceof Response) return authenticated;
	const { who, bearer, caller } = authenticated;

	// Disabled is a dead token, as at `/mcp`; the runner reads the person again.
	// A principal has no person: `verifyAccessToken` has already refused a
	// disabled one, and the runner reads its scopes and `disabled_at` again.
	if (who.kind === 'grant') {
		const [person] = await db
			.select({ disabledAt: staffUser.disabledAt })
			.from(staffUser)
			.where(eq(staffUser.id, who.staffId));
		if (!person || person.disabledAt) {
			const cause = new OAuthError('invalid_token', 'person disabled');
			await recordTokenRefusal(db, { kind: 'access', token: bearer, cause, caller });
			return unauthorized('invalid_token');
		}
	}

	const path = routePath(event.url.pathname);
	const match = path === null ? null : matchRoute(request.method, path);
	if (match === null) return problemResponse(routeProblem('not-found'));
	if ('allow' in match) {
		return problemResponse(routeProblem('method-not-allowed'), { allow: match.allow.join(', ') });
	}
	// Every binding names a registered operation; `rest-bindings.test.ts` holds that.
	const op = getOperation(match.binding.operation)!;

	const decoded = await decodeRequest(request, match, op, config.maxUploadBytes);
	if ('problem' in decoded) return problemResponse(decoded.problem);

	// `scopes: []` is a principal that may do nothing, never an unrestricted one:
	// the runner reads it as the whole of what the token allows.
	const actor =
		who.kind === 'service'
			? {
					kind: 'service' as const,
					principalId: who.principalId,
					credentialId: who.credentialId,
					tokenScopes: who.scopes
				}
			: {
					kind: 'staff' as const,
					staffId: who.staffId,
					via: { kind: 'oauth' as const, grantId: who.grantId, clientHost: who.clientHost }
				};
	const { ip, ua } = caller;
	try {
		const output = await runOperation(op, actor, decoded.input, {
			db,
			locale: config.defaultLocale,
			ip,
			ua
		});
		const etag = etagOf(output);
		return json(output, 200, etag === null ? {} : { etag });
	} catch (cause) {
		if (!(cause instanceof OpError)) throw cause;
		if (cause.code === 'confirmation_required') {
			const pendingActionId = cause.pendingActionId!;
			return json({ status: 'waiting', pendingActionId }, 202, {
				location: `${PREFIX}/pending-actions/${pendingActionId}`
			});
		}
		// Audited as MCP's are: an agent reaching for what its person may not
		// do is a confused agent or a probe, and either is worth seeing.
		if (cause.code === 'forbidden' && who.kind === 'service') {
			await recordEvent(db, {
				action: 'api_v2.call_refused',
				actor: { type: 'service', id: who.principalId, credentialId: who.credentialId },
				subjectType: 'service_principal',
				subjectId: who.principalId,
				ip,
				ua,
				// Absent when the operation has no scope for a principal at all.
				meta: { operation: op.name, scope: cause.scope }
			});
		} else if (cause.code === 'forbidden' && who.kind === 'grant') {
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
		const problem = opProblem(cause);
		// The client sent a `file` part; the two fields it became are the
		// adapter's, not names the client knows.
		const { upload } = match.binding;
		if (
			upload &&
			(problem.body.field === upload.content || problem.body.field === upload.filename)
		) {
			problem.body.field = upload.part;
		}
		if (cause.code === 'forbidden' && cause.scope !== undefined) {
			return problemResponse(problem, insufficientScope(cause.scope));
		}
		return problemResponse(problem);
	}
}
