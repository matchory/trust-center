import { answerSlack, validSlackSignature } from '#lib/server/chat/slack.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { unknownFault } from '#lib/server/fault.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

/** Reads no cookie: the signature is the only credential. */
export const POST: RequestHandler = async ({ request }) => {
	const { egress } = getConfig();
	const secret = egress.enabled ? egress.channels.slack?.signingSecret : undefined;
	if (!secret) return new Response('Not found', { status: 404, headers: NO_STORE });

	// The hook limits the size of a form, and of nothing else.
	const type = request.headers.get('content-type')?.split(';', 1)[0]!.trim().toLowerCase();
	if (type !== 'application/x-www-form-urlencoded') {
		return new Response('Unsupported media type', { status: 415, headers: NO_STORE });
	}

	const body = new Uint8Array(await request.arrayBuffer());
	const signed = validSlackSignature({
		secret,
		timestamp: request.headers.get('x-slack-request-timestamp'),
		signature: request.headers.get('x-slack-signature'),
		body
	});
	if (!signed) return new Response('Unauthorized', { status: 401, headers: NO_STORE });

	let payload: unknown;
	try {
		payload = JSON.parse(new URLSearchParams(new TextDecoder().decode(body)).get('payload') ?? '');
	} catch {
		return new Response('Bad request', { status: 400, headers: NO_STORE });
	}

	const answer = await answerSlack(getDb(), payload, {
		enabled: egress.enabled,
		allow: egress.allow
	});
	void answer?.after?.().catch((cause: unknown) => {
		console.error(JSON.stringify({ level: 'error', scope: 'chat', ...unknownFault(cause) }));
	});
	return answer?.body
		? Response.json(answer.body, { headers: NO_STORE })
		: new Response(null, { status: 200, headers: NO_STORE });
};
