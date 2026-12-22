import { sql } from 'drizzle-orm';
import { accessRequest, auditEvent, requester } from '../db/schema';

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
