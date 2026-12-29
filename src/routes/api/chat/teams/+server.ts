import { inBackground } from '#lib/server/chat/background.ts';
import { answerTeams } from '#lib/server/chat/teams.ts';
import { verifyTeamsToken } from '#lib/server/chat/teams-auth.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

/** Reads no cookie: Microsoft's token is the only credential. */
export const POST: RequestHandler = async ({ request }) => {
	const { egress } = getConfig();
	const teams = egress.enabled ? egress.channels.teams : undefined;
	if (!teams) return new Response('Not found', { status: 404, headers: NO_STORE });

	const claims = await verifyTeamsToken(request.headers.get('authorization'), teams.appId);
	if (!claims) return new Response('Unauthorized', { status: 401, headers: NO_STORE });

	const activity = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	// The claim's name is in lower case in the tokens, and in camel case in Microsoft's guide.
	const serviceUrl = claims.serviceurl ?? claims.serviceUrl;
	if (
		typeof serviceUrl !== 'string' ||
		activity?.serviceUrl !== serviceUrl ||
		activity.channelId !== 'msteams'
	) {
		return new Response('Forbidden', { status: 403, headers: NO_STORE });
	}

	const answer = await answerTeams(getDb(), activity);
	if (answer?.after) inBackground(answer.after);
	return answer
		? Response.json(answer.body, { headers: NO_STORE })
		: new Response(null, { status: 200, headers: NO_STORE });
};
