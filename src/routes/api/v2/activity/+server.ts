import { ActivityIdsUnfit } from '#lib/server/audit/stream.ts';
import {
	CursorSuperseded,
	CursorUnknown,
	decodeCursor,
	readActivity,
	serializeActivityPage
} from '#lib/server/rest/activity.ts';
import { recordRead } from '#lib/server/rest/reads.ts';
import { clientEndpoint } from '#lib/server/rest/client-endpoint.ts';
import { routeProblem, type ProblemKind } from '#lib/server/rest/problem.ts';
import { problemResponse, respond } from '#lib/server/rest/respond.ts';
import type { RequestHandler } from './$types';

const refused = (kind: ProblemKind, detail: string) => problemResponse(routeProblem(kind, detail));

export const GET: RequestHandler = (event) =>
	clientEndpoint(event, 'activity:read', async (db, client) => {
		const raw = event.url.searchParams.get('cursor');
		const cursor = decodeCursor(raw);
		// Never a silent restart: the consumer would re-read the whole log and look like it was
		// working.
		if (raw && !cursor) return refused('invalid', 'invalid cursor');

		const limitParam = event.url.searchParams.get('limit');
		const limit = limitParam ? Number(limitParam) : undefined;
		if (limit !== undefined && !Number.isInteger(limit)) return refused('invalid', 'invalid limit');

		let page;
		try {
			page = await readActivity(db, {
				cursor,
				action: event.url.searchParams.get('action') ?? undefined,
				limit
			});
		} catch (cause) {
			if (cause instanceof CursorSuperseded) {
				return refused(
					'invalid',
					'stale cursor: the activity ids were rebuilt or the database restored since it was issued; start again without a cursor'
				);
			}
			if (cause instanceof CursorUnknown) return refused('invalid', 'invalid cursor');
			if (cause instanceof ActivityIdsUnfit) {
				return refused(
					'unavailable',
					'the activity log is unavailable: the database was restored or moved and its activity ids have not been rebuilt (tools/rebuild-activity-ids.js)'
				);
			}
			throw cause;
		}

		await recordRead(db, { principalId: client.principalId, events: page.events });

		// Not JSON.stringify: `meta` is raw jsonb text, which that would publish as a quoted string.
		return respond(serializeActivityPage(page), 200, 'application/json');
	});
