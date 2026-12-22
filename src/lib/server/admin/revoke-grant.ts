import { revokeGrant } from '../access/grants';
import { recordEvent } from '../audit';
import { getDb } from '../db/instance';
import { clientIp } from '../http/client-ip';
import type { RequestEvent } from '@sveltejs/kit';

/** The revoke action of the grants list and of a grant's own page. */
export async function revokeGrantAction(event: RequestEvent, grantId: string) {
	const db = getDb();
	const staffId = event.locals.staff!.id;
	// The log is append-only, so the event is written only for a revocation
	// that happened: a double submit, or a form from a stale tab, must not add
	// one for a grant that had already ended.
	if (!(await revokeGrant(db, grantId, staffId))) return { revoked: true };

	// Nothing derived from the requester: spec §10 keeps their personal data
	// out of meta, and the grant id already names the row.
	await recordEvent(db, {
		action: 'access_grant.revoked',
		actor: { type: 'staff', id: staffId },
		subjectType: 'access_grant',
		subjectId: grantId,
		ip: clientIp(event) ?? undefined
	});

	return { revoked: true };
}
