import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { isInviteAddress, MAX_BULK_INVITES } from '#lib/admin/invite-addresses.ts';
import { lookupInvitees, searchInvitees } from '#lib/server/access/invite-lookup.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

/**
 * The invitation form's two questions while the operator types: who these
 * addresses are and which company their domains are (`emails`, anyone who may
 * invite), and who matches a fragment (`q`, an admin only, as browsing the
 * requester list is: see `invite-lookup.ts`).
 *
 * A POST with a JSON body, though it writes nothing: what is asked is a
 * person's address or a fragment of their name, and a query string would put
 * it in every access log between the browser and here. A JSON body is also no
 * cross-site form (it needs a preflight), so `isCrossSiteFormRequest` has
 * nothing to refuse.
 *
 * An endpoint runs without the console layout's load, so it checks the staff
 * session and the role itself; the hook's role gate refuses a contributor by
 * the matched route before this runs, and says nothing about `q`.
 */
const address = z.string().max(254).refine(isInviteAddress);

const body = z.union([
	z.object({
		q: z.string().max(254),
		// The addresses already chosen, so they do not take the list's places.
		exclude: z.array(z.string().max(254)).max(MAX_BULK_INVITES).default([])
	}),
	// A whole paste in one question, counted once.
	z.object({ emails: z.array(address).min(1).max(MAX_BULK_INVITES) })
]);

/**
 * Per staff member, generous for typing (one question per pause, one per
 * paste) and far below what would read the table out a letter pair at a time.
 */
const LOOKUPS_PER_MINUTE = 120;

export const POST: RequestHandler = async ({ locals, request }) => {
	const staff = locals.staff;
	if (!staff) error(403, 'Not signed in.');
	if (staff.role !== 'admin' && staff.role !== 'approver') {
		error(403, 'Inviting is open to approvers and administrators.');
	}

	const parsed = body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, 'Expected { q } or { emails } of valid addresses.');
	if ('q' in parsed.data && staff.role !== 'admin') {
		error(403, 'Searching requesters is restricted to administrators.');
	}

	const db = getDb();
	const limit = await consumeRateLimit(db, {
		key: rateLimitKey('invite-lookup', staff.id),
		limit: LOOKUPS_PER_MINUTE,
		windowSeconds: 60
	});
	if (!limit.allowed) {
		return json(
			{ message: 'Too many lookups. Try again shortly.' },
			{ status: 429, headers: { 'retry-after': String(limit.retryAfterSeconds) } }
		);
	}

	const answer =
		'q' in parsed.data
			? { people: await searchInvitees(db, parsed.data.q, parsed.data.exclude) }
			: { people: await lookupInvitees(db, parsed.data.emails) };
	return json(answer, { headers: { 'cache-control': 'no-store' } });
};
