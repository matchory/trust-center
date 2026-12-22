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

/** Decoded per segment: the router's parameter is decoded whole, so `%2F` would become a separator. */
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

export async function handleRest(event: RequestEvent): Promise<Response> {
	const { request } = event;
	const config = getConfig();
	const db = getDb();

	const authenticated = await authenticateApi(db, event);
	if (authenticated instanceof Response) return authenticated;
	const { who, bearer, caller } = authenticated;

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
	const op = getOperation(match.binding.operation)!;

	const decoded = await decodeRequest(request, match, op, config.maxUploadBytes);
	if ('problem' in decoded) return problemResponse(decoded.problem);

	// An empty list allows nothing; it must never read as unrestricted.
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
		if (cause.code === 'forbidden' && who.kind === 'service') {
			await recordEvent(db, {
				action: 'api_v2.call_refused',
				actor: { type: 'service', id: who.principalId, credentialId: who.credentialId },
				subjectType: 'service_principal',
				subjectId: who.principalId,
				ip,
				ua,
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
