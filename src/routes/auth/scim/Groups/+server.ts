import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { createScimGroup, listScimGroups, toGroupResource } from '#lib/server/scim/groups.ts';
import {
	LIST_SCHEMA,
	membersExcluded,
	parseGroupBody,
	parseGroupFilter,
	parsePaging,
	scimResponse
} from '#lib/server/scim/protocol.ts';
import { readJson, roleGroups, scim } from '#lib/server/scim/route.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = (event) =>
	scim(event, async () => {
		const params = event.url.searchParams;
		const filter = parseGroupFilter(params.get('filter'));
		const paging = parsePaging(params);
		const withMembers = !membersExcluded(params);
		const { total, rows } = await listScimGroups(getDb(), filter, paging, withMembers);
		const { baseUrl } = getConfig();

		return scimResponse({
			schemas: [LIST_SCHEMA],
			totalResults: total,
			startIndex: paging.startIndex,
			itemsPerPage: rows.length,
			Resources: rows.map((row) => toGroupResource(row, baseUrl, withMembers))
		});
	});

export const POST: RequestHandler = (event) =>
	scim(event, async (actor) => {
		const body = parseGroupBody(await readJson(event.request));
		const row = await createScimGroup(getDb(), body, actor, roleGroups());
		const resource = toGroupResource(row, getConfig().baseUrl);

		return scimResponse(resource, 201, { location: resource.meta.location });
	});
