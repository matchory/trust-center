import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import { recordEvent } from '../audit';
import { accessRequest, auditEvent, requester, staffUser } from '../db/schema';
import type { Db } from '../db';

/**
 * By the event, not by the dates: earlier versions let staff decide on an erased person's request.
 * Needs `requester` joined.
 */
export const closedByErasure = sql<boolean>`(${accessRequest.status} = 'denied'
	AND ${requester.purgedAt} IS NOT NULL
	AND EXISTS (
		SELECT 1 FROM ${auditEvent}
		WHERE ${auditEvent.subjectType} = 'access_request'
			AND ${auditEvent.subjectId} = ${accessRequest.id}::text
			AND ${auditEvent.action} = 'access_request.closed'
	))`;

/**
 * `purgeRequester` closes the person's own; without `by`, the job closes what a version that did
 * not do so left open.
 */
export async function closeErasedRequests(
	db: Db,
	by?: { requesterId: string; staffUserId: string; ip: string | null }
): Promise<void> {
	await db.transaction(async (tx) => {
		const closed = await tx
			.update(accessRequest)
			.set({
				status: 'denied',
				decidedAt: new Date(),
				// Without a staff id the decision would read as an access rule's.
				decidedByStaffId:
					by?.staffUserId ??
					sql`(
						SELECT ${staffUser.id} FROM ${auditEvent}
						INNER JOIN ${staffUser} ON ${staffUser.id}::text = ${auditEvent.actorId}
						WHERE ${auditEvent.action} = 'requester.purged'
						  AND ${auditEvent.subjectId} = ${accessRequest.requesterId}::text
						LIMIT 1
					)`
			})
			.where(
				and(
					inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES]),
					inArray(
						accessRequest.requesterId,
						tx
							.select({ id: requester.id })
							.from(requester)
							.where(
								and(
									isNotNull(requester.purgedAt),
									by ? eq(requester.id, by.requesterId) : undefined
								)
							)
					)
				)
			)
			.returning({ id: accessRequest.id });

		for (const { id } of closed) {
			await recordEvent(tx, {
				action: 'access_request.closed',
				actor: by ? { type: 'staff', id: by.staffUserId } : { type: 'system', id: null },
				subjectType: 'access_request',
				subjectId: id,
				ip: by?.ip ?? undefined
			});
		}
	});
}
