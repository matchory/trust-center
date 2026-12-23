import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { parseUserBody, ScimError, scimResponse } from '#lib/server/scim/protocol.ts';
import { readJson, scim } from '#lib/server/scim/route.ts';
import { getScimUser, patchScimUser, replaceScimUser, toResource } from '#lib/server/scim/users.ts';
import type { RequestHandler } from './$types';

// No DELETE: the hook's cross-site check refuses one with no content type and no Origin, as SCIM
// clients send it.

export const GET: RequestHandler = (event) =>
	scim(event, async () => {
		const row = await getScimUser(getDb(), event.params.id);
		if (!row) throw new ScimError(404, undefined, 'no such user');

		return scimResponse(toResource(row, getConfig().baseUrl));
	});

export const PUT: RequestHandler = (event) =>
	scim(event, async (actor) => {
		const fields = parseUserBody(await readJson(event.request));
		const row = await replaceScimUser(getDb(), event.params.id, fields, actor);

		return scimResponse(toResource(row, getConfig().baseUrl));
	});

export const PATCH: RequestHandler = (event) =>
	scim(event, async (actor) => {
		const body = await readJson(event.request);
		const row = await patchScimUser(getDb(), event.params.id, body, actor);

		return scimResponse(toResource(row, getConfig().baseUrl));
	});
