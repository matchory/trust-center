import type { EventModel } from './model';

/** `seq` stays a string: a bigint read as a JSON number loses precision above 2^53. */
export function webhookBody(model: EventModel): string {
	return JSON.stringify({
		type: model.action,
		timestamp: model.at.toISOString(),
		event_id: model.eventId,
		seq: model.seq,
		verified: model.verified,
		subject: model.subject,
		actor: model.actor,
		summary: model.summary,
		link: model.link,
		data: model.data
	});
}
