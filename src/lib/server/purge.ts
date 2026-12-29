import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { closeErasedRequests } from './access/erasure';
import { recordEvent } from './audit';
import {
	accessRequest,
	accessRequestQuestion,
	magicLink,
	ndaAcceptance,
	outboundEmail,
	requester,
	requesterSession
} from './db/schema';
import { eraseSubscription } from './subscriptions';
import type { Db } from './db';
import type { StorageAdapter } from './storage';

/**
 * `nda_acceptance` keeps its identity columns (GDPR Art. 17(3)(e)); only its PDF goes. `null` when
 * the person is erased already.
 */
export async function purgeRequester(
	db: Db,
	input: {
		requesterId: string;
		staffUserId: string;
		ip: string | null;
		storage: StorageAdapter;
	}
): Promise<{ eventsPseudonymized: number } | null> {
	return db.transaction(async (tx) => {
		// Locked first, as `unlessPurged` does: what the person is doing meanwhile is either finished,
		// and cleared here, or refused.
		const [person] = await tx
			.select({ email: requester.email })
			.from(requester)
			.where(and(eq(requester.id, input.requesterId), isNull(requester.purgedAt)))
			.for('update');
		if (!person) return null;

		// The `system` rows are what this person did unverified. Any other actor is not them, and keeps
		// its id and address. An acceptance keeps the person's name, so its id leads to them.
		const pseudonymized = await tx.execute<{ id: string }>(sql`
			UPDATE audit_event
			SET actor_id = CASE WHEN actor_type NOT IN ('requester', 'system') THEN actor_id END,
				ip = CASE WHEN actor_type NOT IN ('requester', 'system') THEN ip END,
				ua = CASE WHEN actor_type NOT IN ('requester', 'system') THEN ua END,
				subject_id = CASE
					WHEN subject_type IN ('requester', 'nda_acceptance') THEN NULL
					ELSE subject_id
				END
			WHERE (actor_type = 'requester' AND actor_id = ${input.requesterId})
				OR (subject_type = 'requester' AND subject_id = ${input.requesterId})
				OR (
					subject_type = 'nda_acceptance' AND subject_id IN (
						SELECT id::text FROM nda_acceptance WHERE requester_id = ${input.requesterId}
					)
				)
				OR (
					actor_type = 'system' AND subject_type = 'access_request' AND subject_id IN (
						SELECT id::text FROM access_request WHERE requester_id = ${input.requesterId}
					)
				)
			RETURNING id
		`);

		await tx.delete(requesterSession).where(eq(requesterSession.requesterId, input.requesterId));

		// A link used after the erasure would record a fresh address no second purge can clear.
		await tx.delete(magicLink).where(eq(magicLink.requesterId, input.requesterId));

		await tx
			.update(accessRequest)
			.set({ justification: null })
			.where(eq(accessRequest.requesterId, input.requesterId));

		await tx
			.delete(accessRequestQuestion)
			.where(
				inArray(
					accessRequestQuestion.requestId,
					tx
						.select({ id: accessRequest.id })
						.from(accessRequest)
						.where(eq(accessRequest.requesterId, input.requesterId))
				)
			);

		const subscriptionEvents = await eraseSubscription(tx, person.email);

		await tx
			.update(outboundEmail)
			.set({ status: 'failed', lastError: 'requester purged' })
			.where(and(eq(outboundEmail.to, person.email), eq(outboundEmail.status, 'pending')));

		// Every row: a delivered mail names the address too, and its payload can hold a signed
		// record's key.
		await tx
			.update(outboundEmail)
			.set({ to: '', payload: {} })
			.where(eq(outboundEmail.to, person.email));

		await tx
			.update(requester)
			.set({
				// Not NULL: the column is unique and NOT NULL.
				email: `purged-${input.requesterId}@invalid`,
				name: '',
				company: '',
				companyDomain: '',
				notes: null,
				purgedAt: new Date()
			})
			.where(eq(requester.id, input.requesterId));

		await closeErasedRequests(tx, input);

		const records = await tx
			.select({ key: ndaAcceptance.recordPdfKey })
			.from(ndaAcceptance)
			.where(
				and(eq(ndaAcceptance.requesterId, input.requesterId), isNotNull(ndaAcceptance.recordPdfKey))
			);

		await tx
			.update(ndaAcceptance)
			.set({ recordPdfKey: null })
			.where(eq(ndaAcceptance.requesterId, input.requesterId));

		// The copies for staff, which the address above does not find.
		const attached = records.map(
			({ key }) =>
				sql`${outboundEmail.payload} @> ${JSON.stringify({ attachments: [{ storageKey: key }] })}::jsonb`
		);
		if (attached.length > 0) {
			await tx
				.update(outboundEmail)
				.set({ status: 'failed', lastError: 'requester purged' })
				.where(and(or(...attached), eq(outboundEmail.status, 'pending')));
			await tx
				.update(outboundEmail)
				.set({ payload: {} })
				.where(or(...attached));
		}

		// Before the commit, unlike every other delete: if storage fails, a retry must still find the
		// keys.
		for (const record of records) await input.storage.delete(record.key!);

		const eventsPseudonymized = pseudonymized.length + subscriptionEvents;
		await recordEvent(tx, {
			action: 'requester.purged',
			actor: { type: 'staff', id: input.staffUserId },
			// Without the id, which would lead back to the person.
			subjectType: 'requester',
			ip: input.ip ?? undefined,
			meta: { eventsPseudonymized }
		});

		return { eventsPseudonymized };
	});
}
