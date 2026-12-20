import type { RequestEvent } from '@sveltejs/kit';
import { bearerToken } from '../http/bearer';
import { getDb } from '../db/instance';
import { ScimError, scimErrorResponse } from './protocol';
import { resolveScimSecret } from './secret';
import type { ScimActor } from './users';

/**
 * Runs a SCIM handler for a caller that presents a live SCIM secret. Every
 * refusal is answered in RFC 7644 §3.12's error schema: a SCIM client may log
 * nothing useful without it.
 *
 * Not rate-limited (#163): the only caller with a valid secret is the IdP, and
 * a first sync is one call per person. A wrong secret costs one indexed lookup.
 */
export async function scim(
	event: RequestEvent,
	handle: (actor: ScimActor) => Promise<Response>
): Promise<Response> {
	try {
		const presented = bearerToken(event.request.headers.get('authorization'));
		const secret = presented && (await resolveScimSecret(getDb(), presented));
		if (!secret) throw new ScimError(401, undefined, 'unauthorized');
		return await handle({ secretId: secret.id });
	} catch (error) {
		if (error instanceof ScimError) return scimErrorResponse(error);
		throw error;
	}
}

export async function readJson(request: Request): Promise<unknown> {
	try {
		return await request.json();
	} catch {
		throw new ScimError(400, 'invalidSyntax', 'the body is not JSON');
	}
}
