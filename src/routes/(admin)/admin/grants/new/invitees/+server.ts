import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { lookupInvitee, searchInvitees } from '#lib/server/access/invite-lookup.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

/**
 * The invitation form's two questions while the operator types: who matches
 * what they typed (`q`), and who an address is or which company its domain is
 * (`email`).
 *
 * A POST with a JSON body, though it writes nothing: what is asked is a
 * person's address or a fragment of their name, and a query string would put
 * it in every access log between the browser and here. A JSON body is also no
 * cross-site form (it needs a preflight), so `isCrossSiteFormRequest` has
 * nothing to refuse.
 *
 * An endpoint runs without the console layout's load, so it checks the staff
 * session itself; the hook's role gate refuses a contributor by the matched
 * route before this runs, and the role check here says the same for anyone
 * reading only this file.
 */
const body = z.union([
	z.object({ q: z.string().max(254) }),
	z.object({ email: z.string().max(254) })
]);

/**
 * Per staff member, generous for typing (one question per pause, and one per
 * address added) and far below what would read the table out a letter pair
 * at a time.
 */
const LOOKUPS_PER_MINUTE = 120;

export const POST: RequestHandler = async ({ locals, request }) => {
	const staff = locals.staff;
	if (!staff) error(403, 'Not signed in.');
	if (staff.role !== 'admin' && staff.role !== 'approver') {
		error(403, 'Inviting is open to approvers and administrators.');
	}

	const parsed = body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, 'Expected { q } or { email }.');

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
			? { people: await searchInvitees(db, parsed.data.q) }
			: await lookupInvitee(db, parsed.data.email);
	return json(answer, { headers: { 'cache-control': 'no-store' } });
};
