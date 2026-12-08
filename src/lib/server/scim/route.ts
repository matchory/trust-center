import { isHttpError, type RequestEvent } from '@sveltejs/kit';
import { requireToken } from '../api/guard';
import { ScimError, scimErrorResponse } from './protocol';
import type { ScimActor } from './users';

/**
 * Runs a SCIM handler behind `requireToken`, so a SCIM token gets the same
 * lookup, rate limit and capability check as every other `/api/v1` caller.
 *
 * The guard rejects through SvelteKit's `error()`, whose body is `{ message }`;
 * a SCIM client expects RFC 7644 §3.12's error schema and may log nothing
 * useful without it, so both kinds of rejection are answered in that shape.
 */
export async function scim(
	event: RequestEvent,
	handle: (actor: ScimActor) => Promise<Response>
): Promise<Response> {
	try {
		const token = await requireToken(event, 'scim:write');
		return await handle({ tokenId: token.id });
	} catch (error) {
		if (error instanceof ScimError) return scimErrorResponse(error);
		if (isHttpError(error)) {
			return scimErrorResponse(new ScimError(error.status, undefined, error.body.message));
		}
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
