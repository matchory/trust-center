import type { EventModel } from '../model';

/** `seq` stays a string: a bigint read as a JSON number loses precision above 2^53. */
export function formatGeneric(model: EventModel): { body: string; contentType: string } {
	return {
		contentType: 'application/json',
		body: JSON.stringify({
			event: model.action,
			at: model.at.toISOString(),
			event_id: model.eventId,
			seq: model.seq,
			delivery_id: model.deliveryId,
			verified: model.verified,
			subject: model.subject,
			actor: model.actor,
			summary: model.summary,
			link: model.link,
			data: model.data
		})
	};
}
