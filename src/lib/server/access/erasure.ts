import { and, eq, inArray, sql } from 'drizzle-orm';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import { recordEvent } from '../audit';
import { accessRequest, auditEvent, requester } from '../db/schema';
import type { Db } from '../db';

/** Needs `requester` joined. */
export const closedByErasure = sql<boolean>`(${accessRequest.status} = 'denied'
	AND ${requester.purgedAt} IS NOT NULL
	AND EXISTS (
		SELECT 1 FROM ${auditEvent}
		WHERE ${auditEvent.subjectType} = 'access_request'
			AND ${auditEvent.subjectId} = ${accessRequest.id}::text
			AND ${auditEvent.action} = 'access_request.closed'
	))`;

export async function closeErasedRequests(
	db: Db,
	by: { requesterId: string; staffUserId: string; ip: string | null }
): Promise<void> {
	await db.transaction(async (tx) => {
		const closed = await tx
			.update(accessRequest)
			.set({
				status: 'denied',
				decidedAt: new Date(),
				decidedByStaffId: by.staffUserId
			})
			.where(
				and(
					inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES]),
					eq(accessRequest.requesterId, by.requesterId)
				)
			)
			.returning({ id: accessRequest.id });

		for (const { id } of closed) {
			await recordEvent(tx, {
				action: 'access_request.closed',
				actor: { type: 'staff', id: by.staffUserId },
				subjectType: 'access_request',
				subjectId: id,
				ip: by.ip ?? undefined
			});
		}
	});
}
