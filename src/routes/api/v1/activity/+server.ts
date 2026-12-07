import { error } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/instance.ts';
import { decodeCursor, readActivity, serializeActivityPage } from '#lib/server/api/activity.ts';
import { API_HEADERS, requireToken } from '#lib/server/api/guard.ts';
import { recordRead } from '#lib/server/api/reads.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const token = await requireToken(event, 'activity:read');

	const raw = event.url.searchParams.get('cursor');
	const cursor = decodeCursor(raw);
	// A cursor that was sent but is not ours is a 400, never a silent restart
	// from the beginning: a consumer that quietly re-read the whole log would
	// look like it was working (spec §7.1.1).
	if (raw && !cursor) error(400, 'invalid cursor');

	const limitParam = event.url.searchParams.get('limit');
	const limit = limitParam ? Number(limitParam) : undefined;
	if (limit !== undefined && !Number.isInteger(limit)) error(400, 'invalid limit');

	const db = getDb();
	const page = await readActivity(db, {
		cursor,
		action: event.url.searchParams.get('action') ?? undefined,
		limit
	});

	await recordRead(db, { tokenId: token.id, events: page.events });

	// `serializeActivityPage` rather than `json(page)`: `meta` is raw jsonb text
	// and `JSON.stringify` would publish it as a quoted string (spec §4.1).
	// API_HEADERS already carries the content type.
	return new Response(serializeActivityPage(page), { headers: API_HEADERS });
};
