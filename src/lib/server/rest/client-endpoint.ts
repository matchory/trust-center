import type { RequestEvent } from '@sveltejs/kit';
import type { Scope } from '../../scopes';
import { recordEvent } from '../audit/index';
import type { Db } from '../db';
import { getDb } from '../db/instance';
import { authenticateAgent } from '../http/agent-auth';
import type { ServiceCaller } from '../service-principals/tokens';
import { routeProblem, scopeProblem } from './problem';
import { agentRefused, insufficientScope, problemResponse } from './respond';

/**
 * An endpoint for API clients alone: the activity feed and facts. Not
 * operations, because those have nothing to do with access and facts feed
 * access rules. A person's agent is refused: these scopes are granted to a
 * client, and no person's role stands for them.
 */
export async function clientEndpoint(
	event: RequestEvent,
	scope: Scope,
	handle: (db: Db, client: ServiceCaller) => Promise<Response>
): Promise<Response> {
	const db = getDb();
	const authenticated = await authenticateAgent(event, 'api');
	if ('refused' in authenticated) return agentRefused(authenticated);

	const { who, caller } = authenticated;
	if (who.kind !== 'service') {
		return problemResponse(routeProblem('forbidden', 'only an API client may call this'));
	}
	if (!who.scopes.includes(scope)) {
		await recordEvent(db, {
			action: 'api_v2.call_refused',
			actor: { type: 'service', id: who.principalId, credentialId: who.credentialId },
			subjectType: 'service_principal',
			subjectId: who.principalId,
			...caller,
			meta: { operation: scope === 'activity:read' ? 'activity' : 'facts', scope }
		});
		return problemResponse(scopeProblem(scope), insufficientScope(scope));
	}

	return handle(db, who);
}
