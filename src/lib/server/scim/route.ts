import type { RequestEvent } from '@sveltejs/kit';
import { bearerToken } from '../http/bearer';
import type { RoleGroups } from '../auth/roles';
import { getConfig } from '../config';
import { getDb } from '../db/instance';
import { ScimError, scimErrorResponse } from './protocol';
import { resolveScimSecret } from './secret';
import type { ScimActor } from './users';

// Not rate-limited: a first sync is one call per person, and a wrong secret costs one indexed
// lookup.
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

export function roleGroups(): RoleGroups {
	const { adminGroup, approverGroup, contributorGroup } = getConfig().oidc;
	return { admin: adminGroup, approver: approverGroup, contributor: contributorGroup };
}

export async function readJson(request: Request): Promise<unknown> {
	try {
		return await request.json();
	} catch {
		throw new ScimError(400, 'invalidSyntax', 'the body is not JSON');
	}
}
