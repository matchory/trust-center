export interface EventModel {
	action: string;
	at: Date;
	eventId: string;
	/** A string: a bigint does not survive JSON.stringify. */
	seq: string;
	deliveryId: string;
	subject: { type: string; id: string } | null;
	actor: { type: string; id: string | null };
	verified: boolean;
	data: Record<string, unknown>;
	summary: string;
	link: string | null;
	/** Whom a message names, and the request it shows as waiting. Never sent. */
	about: { requesterId: string; openRequestId: string | null } | null;
	/** How a waiting request was decided, added to its message afterwards. */
	outcome?: string;
}
