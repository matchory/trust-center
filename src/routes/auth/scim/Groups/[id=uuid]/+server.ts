import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	deleteScimGroup,
	getScimGroup,
	patchScimGroup,
	replaceScimGroup,
	toGroupResource
} from '#lib/server/scim/groups.ts';
import { membersExcluded, parseGroupBody, scimResponse } from '#lib/server/scim/protocol.ts';
import { readJson, roleGroups, scim } from '#lib/server/scim/route.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = (event) =>
	scim(event, async () => {
		const row = await getScimGroup(getDb(), event.params.id);
		const withMembers = !membersExcluded(event.url.searchParams);
		return scimResponse(toGroupResource(row, getConfig().baseUrl, withMembers));
	});

export const PUT: RequestHandler = (event) =>
	scim(event, async (actor) => {
		const body = parseGroupBody(await readJson(event.request));
		const row = await replaceScimGroup(getDb(), event.params.id, body, actor, roleGroups());
		return scimResponse(toGroupResource(row, getConfig().baseUrl));
	});

export const PATCH: RequestHandler = (event) =>
	scim(event, async (actor) => {
		const body = await readJson(event.request);
		const row = await patchScimGroup(getDb(), event.params.id, body, actor, roleGroups());
		return scimResponse(toGroupResource(row, getConfig().baseUrl));
	});

export const DELETE: RequestHandler = (event) =>
	scim(event, async (actor) => {
		await deleteScimGroup(getDb(), event.params.id, actor, roleGroups());
		return scimResponse(null, 204);
	});
