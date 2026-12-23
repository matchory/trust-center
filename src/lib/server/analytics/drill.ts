import { and, sql, type SQL } from 'drizzle-orm';
import { hasFilters, parseDrillParams, parseInsightParams, PARAMS } from '../../insights';
import type { Db } from '../db';
import { accessRequest } from '../db/schema';
import {
	APPROVED,
	arrivalOf,
	bucketOf,
	DECIDED,
	DECISION_BIN,
	DOWNLOADED_AFTER,
	requestFilters,
	resolveScope,
	within
} from './index';

/**
 * The requests a mark on an insights chart counted, as a condition on `access_request` with
 * `requester` joined. No span is applied unless the address names one.
 */
export async function requestDrill(db: Db, params: URLSearchParams, now = new Date()) {
	const { query } = parseInsightParams(params);
	const drill = parseDrillParams(params);
	const ranged = params.has(PARAMS.window) || params.has(PARAMS.from);
	const scope = ranged ? await resolveScope(db, query, now) : null;
	const arrived = arrivalOf(query.timezone);

	const conditions: (SQL | undefined)[] = [
		requestFilters(query),
		scope ? within(accessRequest.createdAt, scope) : undefined,
		scope && drill.bucket !== undefined
			? sql`${bucketOf(accessRequest.createdAt, scope)} = ${drill.bucket}`
			: undefined,
		drill.weekday === undefined ? undefined : sql`${arrived.weekday} = ${drill.weekday}`,
		drill.hour === undefined ? undefined : sql`${arrived.hour} = ${drill.hour}`,
		drill.stage === 'approved' ? APPROVED : undefined,
		drill.stage === 'downloaded' ? sql`(${APPROVED} AND ${DOWNLOADED_AFTER})` : undefined,
		drill.wait === undefined ? undefined : sql`(${DECIDED} AND ${DECISION_BIN} = ${drill.wait})`
	];

	const narrowed = Object.values(drill).some((value) => value !== undefined);
	return {
		active: ranged || narrowed || hasFilters(query),
		where: and(...conditions),
		query,
		drill,
		period: scope && {
			from: scope.since.toISOString(),
			to: scope.until.toISOString(),
			range: scope.range,
			days: scope.days,
			unit: scope.unit
		},
		/** A request nobody verified is counted by the charts and never listed. */
		unlisted: drill.stage === undefined && drill.wait === undefined
	};
}
