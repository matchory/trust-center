import { and, eq, inArray, sql } from 'drizzle-orm';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import {
	accessRequest,
	auditEvent,
	channelMessage,
	eventEndpoint,
	requester,
	staffUser,
	type ChannelKind
} from '../db/schema';
import { MAX_ATTEMPTS, retryDelaySeconds, type PostedMessage } from './client';
import { enrichEvent, type EnrichContext } from './enrich';
import { updateMessage, type Destination, type SendOptions } from './send';
import type { Db } from '../db';
import type { EventModel } from './model';

/** Slack allows about fifty changes a minute, and a tick comes every fifteen seconds. */
export const REDRAW_LIMIT = 10;

type MessageRow = typeof channelMessage.$inferSelect;
export type ClaimedMessage = MessageRow & { claim: string; erased: boolean };

export async function storeMessage(
	db: Db,
	to: Destination,
	model: EventModel,
	message: PostedMessage | undefined
): Promise<void> {
	const { about } = model;
	if (to.kind === 'webhook' || !about) return;
	if (!message) {
		console.error(
			JSON.stringify({
				level: 'error',
				job: 'egress:deliver',
				message: `${to.kind} did not say where it put a message, which can no longer be changed`,
				deliveryId: model.deliveryId
			})
		);
		return;
	}

	await db.transaction(async (tx) => {
		const [endpoint] = await tx
			.select({ id: eventEndpoint.id })
			.from(eventEndpoint)
			.where(eq(eventEndpoint.id, to.id))
			.for('key share');
		await tx
			.insert(channelMessage)
			.values({
				endpointId: endpoint?.id ?? null,
				kind: to.kind,
				channelId: to.channelId,
				...message,
				auditSeq: BigInt(model.seq),
				requesterId: about.requesterId,
				openRequestId: about.openRequestId
			})
			.onConflictDoNothing();
	});
}

/**
 * Found from the state of the request and the person, so a message stored while either changed is
 * found as well.
 */
export async function claimMessages(
	tx: Db,
	channels: SendOptions['channels']
): Promise<ClaimedMessage[]> {
	const kinds = (['slack', 'teams'] as const).filter((kind) => channels[kind]);
	if (kinds.length === 0) return [];

	const ofErased = tx
		.select({ id: channelMessage.id })
		.from(channelMessage)
		.innerJoin(requester, eq(requester.id, channelMessage.requesterId))
		.where(sql`${requester.purgedAt} IS NOT NULL`);
	const ofDecided = tx
		.select({ id: channelMessage.id })
		.from(channelMessage)
		.innerJoin(accessRequest, eq(accessRequest.id, channelMessage.openRequestId))
		.where(sql`${accessRequest.status} NOT IN ${[...OPEN_REQUEST_STATUSES]}`);

	const rows = await tx
		.select({ message: channelMessage, purgedAt: requester.purgedAt })
		.from(channelMessage)
		.innerJoin(requester, eq(requester.id, channelMessage.requesterId))
		.where(
			and(
				inArray(channelMessage.id, ofErased.unionAll(ofDecided)),
				inArray(channelMessage.kind, kinds),
				sql`${channelMessage.nextAttemptAt} <= now()`
			)
		)
		.orderBy(channelMessage.nextAttemptAt)
		.limit(REDRAW_LIMIT)
		.for('update', { of: channelMessage, skipLocked: true });
	if (rows.length === 0) return [];

	const [claimed] = await tx
		.update(channelMessage)
		.set({ nextAttemptAt: sql`now() + interval '15 minutes'` })
		.where(
			inArray(
				channelMessage.id,
				rows.map((row) => row.message.id)
			)
		)
		.returning({ claim: sql<string>`${channelMessage.nextAttemptAt}::text` });

	return rows.map(({ message, purgedAt }) => ({
		...message,
		claim: claimed!.claim,
		erased: purgedAt !== null
	}));
}

const DECIDED_WORDS: Record<string, string> = { approved: 'Approved', denied: 'Denied' };

async function decidedModel(
	db: Db,
	row: ClaimedMessage,
	context: EnrichContext
): Promise<EventModel | null> {
	if (row.openRequestId === null) return null;
	const [[audit], [decision]] = await Promise.all([
		db.select().from(auditEvent).where(eq(auditEvent.seq, row.auditSeq)),
		db
			.select({ status: accessRequest.status, by: staffUser.name })
			.from(accessRequest)
			.leftJoin(staffUser, eq(staffUser.id, accessRequest.decidedByStaffId))
			.where(eq(accessRequest.id, row.openRequestId))
	]);
	if (!audit || !decision) return null;

	const enriched = await enrichEvent(db, audit, context);
	if (enriched.kind === 'skip') return null;

	const verb = DECIDED_WORDS[decision.status] ?? 'Decided';
	return {
		...enriched.model,
		deliveryId: row.id,
		outcome: decision.by ? `${verb} by ${decision.by}` : verb
	};
}

/** A stored message as it stands while its request waits, or null once it is decided or erased. */
export async function waitingModel(
	db: Db,
	at: { kind: ChannelKind; channelId: string; messageId: string },
	context: EnrichContext
): Promise<EventModel | null> {
	const [row] = await db
		.select({ id: channelMessage.id, audit: auditEvent })
		.from(channelMessage)
		.innerJoin(auditEvent, eq(auditEvent.seq, channelMessage.auditSeq))
		.where(
			and(
				eq(channelMessage.kind, at.kind),
				eq(channelMessage.channelId, at.channelId),
				eq(channelMessage.messageId, at.messageId)
			)
		);
	const enriched = row && (await enrichEvent(db, row.audit, context));
	if (!enriched || enriched.kind === 'skip') return null;
	const { decisions } = enriched.model.about ?? {};
	return decisions?.length ? { ...enriched.model, deliveryId: row.id, decisions } : null;
}

export async function redrawMessages(
	db: Db,
	claimed: readonly ClaimedMessage[],
	options: SendOptions & EnrichContext
): Promise<void> {
	for (const row of claimed) {
		const mine = and(
			eq(channelMessage.id, row.id),
			sql`${channelMessage.nextAttemptAt} = ${row.claim}::timestamptz`
		);

		const model = row.erased ? null : await decidedModel(db, row, options);
		// Erased since the claim: the next tick blanks it.
		if (!row.erased && !model) {
			await db
				.update(channelMessage)
				.set({ nextAttemptAt: sql`now()` })
				.where(mine);
			continue;
		}

		const outcome = await updateMessage(row, model, options);
		if (outcome.kind === 'failed' ? outcome.gone : row.erased) {
			await db.delete(channelMessage).where(mine);
			continue;
		}

		const attempts = row.attempts + 1;
		if (
			outcome.kind === 'delivered' ||
			(!row.erased && (!outcome.retryable || attempts >= MAX_ATTEMPTS))
		) {
			await db
				.update(channelMessage)
				.set({ openRequestId: null, attempts: 0, nextAttemptAt: sql`now()` })
				.where(mine);
			continue;
		}

		// Never given up for an erased person: nothing else would remove the name.
		if (row.erased && attempts >= MAX_ATTEMPTS) {
			console.error(
				JSON.stringify({
					level: 'error',
					job: 'egress:deliver',
					message: `a ${row.kind} message of an erased person could not be blanked`,
					reason: outcome.reason,
					id: row.id
				})
			);
		}
		await db
			.update(channelMessage)
			.set({
				attempts,
				nextAttemptAt: sql`now() + make_interval(secs => ${retryDelaySeconds(attempts, outcome.retryAfterSeconds)})`
			})
			.where(mine);
	}
}
