import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { isInviteAddress, MAX_BULK_INVITES } from '#lib/admin/invite-addresses.ts';
import { lookupInvitees, searchInvitees } from '#lib/server/access/invite-lookup.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

const address = z.string().refine(isInviteAddress);

const body = z.union([
	z.object({
		q: z.string().max(254),
		exclude: z.array(z.string().max(254)).max(MAX_BULK_INVITES).default([])
	}),
	z.object({ emails: z.array(address).min(1).max(MAX_BULK_INVITES) })
]);

/** Per staff member; far below what would read the requester table out a letter pair at a time. */
const LOOKUPS_PER_MINUTE = 120;

/**
 * POST, so addresses and name fragments stay out of access logs. The console layout's guard does
 * not run for an endpoint, so it checks session and role itself.
 */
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
