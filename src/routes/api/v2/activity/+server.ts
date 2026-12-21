import {
	ActivityIdsUnfit,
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
		// A cursor that was sent but is not ours is refused, never a silent restart
		// from the beginning: a consumer that quietly re-read the whole log would
		// look like it was working (spec §7.1.1).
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
			// Refused like the malformed cursor above, and for its reason: the consumer
			// has to be told to start over, because every quiet answer loses events.
			if (cause instanceof CursorSuperseded) {
				return refused(
					'invalid',
					'stale cursor: the activity ids were rebuilt or the database restored since it was issued; start again without a cursor'
				);
			}
			if (cause instanceof CursorUnknown) return refused('invalid', 'invalid cursor');
			// Nothing the consumer can do, and not a fault to retry past: the
			// operator has a command to run (docs/self-hosting.md §6).
			if (cause instanceof ActivityIdsUnfit) {
				return refused(
					'unavailable',
					'the activity log is unavailable: the database was restored or moved and its activity ids have not been rebuilt (tools/rebuild-activity-ids.js)'
				);
			}
			throw cause;
		}

		await recordRead(db, { principalId: client.principalId, events: page.events });

		// `serializeActivityPage` rather than JSON.stringify: `meta` is raw jsonb
		// text, which that would publish as a quoted string (spec §4.1).
		return respond(serializeActivityPage(page), 200, 'application/json');
	});
