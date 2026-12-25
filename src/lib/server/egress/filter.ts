import { inArray } from 'drizzle-orm';
import { eventEndpointFilter } from '../db/schema';
import { isTopic, NOTIFICATION_TOPICS, type NotificationTopic } from '../../notification-topics';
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

// No pattern can hold a colon, so a webhook's filter is never taken for a topic.
const TOPIC_PREFIX = 'topic:';

export function topicFilter(topic: NotificationTopic): string {
	return TOPIC_PREFIX + topic;
}

export function topicOf(filter: string): NotificationTopic | undefined {
	const topic = filter.slice(TOPIC_PREFIX.length);
	return filter.startsWith(TOPIC_PREFIX) && isTopic(topic) ? topic : undefined;
}

/** A channel stores its topics by name, so an event added to a topic reaches it. */
export function matchesFilter(filter: string, action: string): boolean {
	const topic = topicOf(filter);
	return topic
		? (NOTIFICATION_TOPICS[topic] as readonly string[]).includes(action)
		: matchesPattern(filter, action);
}

export async function filtersByEndpoint(
	db: Db,
	ids: readonly string[]
): Promise<Map<string, string[]>> {
	const rows = await db
		.select({ endpointId: eventEndpointFilter.endpointId, pattern: eventEndpointFilter.pattern })
		.from(eventEndpointFilter)
		.where(inArray(eventEndpointFilter.endpointId, ids))
		.orderBy(eventEndpointFilter.pattern);

	const filters = new Map<string, string[]>();
	for (const row of rows) {
		const bucket = filters.get(row.endpointId);
		if (bucket) bucket.push(row.pattern);
		else filters.set(row.endpointId, [row.pattern]);
	}

	return filters;
}
