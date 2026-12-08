import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	LIST_SCHEMA,
	parseFilter,
	parsePaging,
	parseUserBody,
	scimResponse
} from '#lib/server/scim/protocol.ts';
import { readJson, scim } from '#lib/server/scim/route.ts';
import { createScimUser, listScimUsers, toResource } from '#lib/server/scim/users.ts';
import type { RequestHandler } from './$types';

/**
 * Before creating a user, IdP clients ask whether one exists with
 * `filter=userName eq "…"` (Entra ID) or page through the whole list (Okta).
 */
export const GET: RequestHandler = (event) =>
	scim(event, async () => {
		const filter = parseFilter(event.url.searchParams.get('filter'));
		const paging = parsePaging(event.url.searchParams);
		const { total, rows } = await listScimUsers(getDb(), filter, paging);
		const { baseUrl } = getConfig();

		return scimResponse({
			schemas: [LIST_SCHEMA],
			totalResults: total,
			startIndex: paging.startIndex,
			itemsPerPage: rows.length,
			Resources: rows.map((row) => toResource(row, baseUrl))
		});
	});

export const POST: RequestHandler = (event) =>
	scim(event, async (actor) => {
		const fields = parseUserBody(await readJson(event.request));
		const row = await createScimUser(getDb(), fields, actor);
		const resource = toResource(row, getConfig().baseUrl);

		return scimResponse(resource, 201, { location: resource.meta.location });
	});
