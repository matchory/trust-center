import { inArray } from 'drizzle-orm';
import { eventEndpointFilter } from '../db/schema';
import type { Db } from '../db';

const SEGMENT = '[a-z0-9_-]+';
const PATTERN = new RegExp(`^${SEGMENT}(\\.${SEGMENT})*(\\.\\*)?$`);

export function isValidPattern(pattern: string): boolean {
	return PATTERN.test(pattern);
}

/** Matches on segment boundaries: `a.*` matches `a.b.c`, but neither `a` nor `ab.c`. */
export function matchesPattern(pattern: string, action: string): boolean {
	if (!pattern.endsWith('.*')) return pattern === action;

	const prefix = pattern.slice(0, -1);
	return action.startsWith(prefix) && action.length > prefix.length;
}

export async function patternsByEndpoint(
	db: Db,
	ids: readonly string[]
): Promise<Map<string, string[]>> {
	const rows = await db
		.select({ endpointId: eventEndpointFilter.endpointId, pattern: eventEndpointFilter.pattern })
		.from(eventEndpointFilter)
		.where(inArray(eventEndpointFilter.endpointId, ids))
		.orderBy(eventEndpointFilter.pattern);

	const patterns = new Map<string, string[]>();
	for (const row of rows) {
		const bucket = patterns.get(row.endpointId);
		if (bucket) bucket.push(row.pattern);
		else patterns.set(row.endpointId, [row.pattern]);
	}

	return patterns;
}
