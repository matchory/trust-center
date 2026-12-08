import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { parseUserBody, ScimError, scimResponse } from '#lib/server/scim/protocol.ts';
import { readJson, scim } from '#lib/server/scim/route.ts';
import { getScimUser, patchScimUser, replaceScimUser, toResource } from '#lib/server/scim/users.ts';
import type { RequestHandler } from './$types';

/*
 * No DELETE. SvelteKit refuses a DELETE that carries no content type and no
 * matching Origin as a cross-site form submission, before any hook runs, and a
 * server-to-server SCIM client sends exactly that. Opting out of the check is
 * all-or-nothing, so the trade is the other way round: deactivation is
 * PATCH or PUT `active: false`, which is what Entra ID and Okta send when a
 * person is disabled or unassigned, and an operator unticks Entra's "Delete"
 * target action (docs/self-hosting.md §15).
 */

export const GET: RequestHandler = (event) =>
	scim(event, async () => {
		const row = await getScimUser(getDb(), event.params.id);
		if (!row) throw new ScimError(404, undefined, 'no such user');

		return scimResponse(toResource(row, getConfig().baseUrl));
	});

/** Okta's update, and how it deactivates: the whole user, `active: false`. */
export const PUT: RequestHandler = (event) =>
	scim(event, async (actor) => {
		const fields = parseUserBody(await readJson(event.request));
		const row = await replaceScimUser(getDb(), event.params.id, fields, actor);

		return scimResponse(toResource(row, getConfig().baseUrl));
	});

/** Entra ID's update, and how it deactivates: `replace active False`. */
export const PATCH: RequestHandler = (event) =>
	scim(event, async (actor) => {
		const body = await readJson(event.request);
		const row = await patchScimUser(getDb(), event.params.id, body, actor);

		return scimResponse(toResource(row, getConfig().baseUrl));
	});
