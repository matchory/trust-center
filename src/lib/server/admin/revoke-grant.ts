import { revokeGrant } from '../access/grants';
import { recordEvent } from '../audit';
import { getDb } from '../db/instance';
import { clientIp } from '../http/client-ip';
import type { RequestEvent } from '@sveltejs/kit';

export async function revokeGrantAction(event: RequestEvent, grantId: string) {
	const db = getDb();
	const staffId = event.locals.staff!.id;
	await db.transaction(async (tx) => {
		// The log is append-only: no event for a revocation that did not happen.
		if (!(await revokeGrant(tx, grantId, staffId))) return;

		// No requester personal data in meta: erasure cannot reach it.
		await recordEvent(tx, {
			action: 'access_grant.revoked',
			actor: { type: 'staff', id: staffId },
			subjectType: 'access_grant',
			subjectId: grantId,
			ip: clientIp(event) ?? undefined
		});
	});

	return { revoked: true };
}
