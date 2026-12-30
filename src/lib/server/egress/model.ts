export type ChatDecision = 'approve' | 'deny';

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
	about: {
		requesterId: string;
		openRequestId: string | null;
		/** What can be decided from the message, if its channel allows that. */
		decisions?: readonly ChatDecision[];
	} | null;
	/** The buttons of the message. */
	decisions?: readonly ChatDecision[];
	/** How a waiting request was decided, added to its message afterwards. */
	outcome?: string;
}
