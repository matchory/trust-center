import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { recordEvent } from './audit';
import { accessRequest, magicLink, ndaAcceptance, outboundEmail, requester } from './db/schema';
import { revokeAllRequesterSessions } from './identity/requester';
import type { Db } from './db';
import type { StorageAdapter } from './storage';

/**
 * The one operation spec §10 permits against audit_event other than INSERT: a
 * column-scoped UPDATE setting ip, ua, and actor_id to NULL. It only ever moves
 * data toward less identifiability, it deletes nothing, and it writes its own
 * audit event.
 *
 * The domain rows go further — a requester's identifying columns are blanked
 * outright — but the row itself stays, so grants and requests keep their
 * foreign keys and the record of *what happened* survives the record of *who*.
 *
 * `nda_acceptance` is the one exception, and it is confined to that table: its
 * identity columns stay. Art. 6(1)(b)/(f) with the 17(3)(e) exemption — either
 * the record identifies the counterparty or it should not be retained at all,
 * and pseudonymising them leaves a record saying somebody once typed a name,
 * which is the same as not keeping it. The *rendering* is a different question
 * and goes: it names the person in full, in richer form than any column, and
 * the columns already hold everything the exemption needs.
 *
 * `storage` is an argument rather than a `getStorage()` call, as everywhere
 * else below the route layer.
 *
 * Irreversible by construction, and this side keeps no copy of what it
 * cleared — but that is a statement about this database, not about every copy
 * that exists. **With `AUDIT_SINK_ENABLED` set, audit events shipped before the
 * purge are already in the sink's storage, carrying the three columns this
 * clears** (audit sink spec §6.1). Under the recommended governance-mode object
 * lock the operator retains a principal that can discharge them; under
 * compliance mode nobody can, for the retention period they chose. The purge
 * reaches the sink structurally as well — the UPDATE below bumps each row's
 * `xmin`, so the row re-ships with the columns nulled — but that adds a
 * corrected copy, it does not remove the earlier one. `docs/self-hosting.md`
 * §13 states the boundary for an operator.
 */
export async function purgeRequester(
	db: Db,
	input: {
		requesterId: string;
		staffUserId: string;
		ip: string | null;
		storage: StorageAdapter;
	}
): Promise<{ eventsPseudonymized: number }> {
	return db.transaction(async (tx) => {
		// Locked first, before anything is read: `consumeSignInLink` takes this
		// row `FOR SHARE` before it writes `requester.signed_in`. A sign-in that
		// got there first is committed by the time the UPDATE below reads, and so
		// is pseudonymised with the rest; one that comes after sees `purged_at`.
		await tx
			.select({ id: requester.id })
			.from(requester)
			.where(eq(requester.id, input.requesterId))
			.for('update');

		// Exactly the three columns spec §10 names. Written as an explicit SET of
		// three NULLs rather than a dynamic column list, so widening it is a
		// visible code change and not a configuration accident.
		//
		// Two kinds of row carry this person's address and browser. Their own
		// actions are the obvious one. The other is what was recorded before they
		// had proven anything, under the `system` actor: a request they submitted
		// (`access_request.submitted`) and a sign-in link asked for in their name
		// (`requester.sign_in_requested`). Matching on the actor alone left those
		// behind. A staff row about the same subject is not touched: that address
		// is the operator's.
		const pseudonymized = await tx.execute<{ id: string }>(sql`
			UPDATE audit_event
			SET actor_id = NULL, ip = NULL, ua = NULL
			WHERE (actor_type = 'requester' AND actor_id = ${input.requesterId})
				OR (
					actor_type = 'system' AND (
						(subject_type = 'requester' AND subject_id = ${input.requesterId})
						OR (
							subject_type = 'access_request' AND subject_id IN (
								SELECT id::text FROM access_request WHERE requester_id = ${input.requesterId}
							)
						)
					)
				)
			RETURNING id
		`);

		await revokeAllRequesterSessions(tx, input.requesterId);

		// An unspent sign-in link outlived the erasure: used afterwards it wrote a
		// `requester.signed_in` event naming the old id with a fresh address and
		// browser, which no second purge can clear. Deleted rather than stamped
		// as consumed: a link is worth nothing once its person is gone.
		await tx.delete(magicLink).where(eq(magicLink.requesterId, input.requesterId));

		// The purpose is the requester's own words, and people put a phone number
		// or their role there. `reason` stays: staff wrote it, it is the record of
		// why a request was decided as it was, and it is staff's to keep (it says
		// nothing the requester typed; a question asked of them lives only in its
		// mail, which is blanked below).
		await tx
			.update(accessRequest)
			.set({ justification: null })
			.where(eq(accessRequest.requesterId, input.requesterId));

		const [row] = await tx
			.select({ email: requester.email })
			.from(requester)
			.where(eq(requester.id, input.requesterId))
			.limit(1);

		// Read before the address is blanked below, and the two mail updates run
		// in this order for the same reason: both match on `to`.
		if (row) {
			// Only a pending row can still be delivered, and a purge that leaves
			// one queued would mail a person who asked to be forgotten.
			await tx
				.update(outboundEmail)
				.set({ status: 'failed', lastError: 'requester purged' })
				.where(and(eq(outboundEmail.to, row.email), eq(outboundEmail.status, 'pending')));

			// Every row, not just the pending ones: a delivered notification names
			// the address as plainly as an undelivered one. The rows themselves
			// stay — that a notification went out is a fact about the system, not
			// about the person. `to` is NOT NULL, so it is blanked, not nulled.
			//
			// The payload goes in the same statement, and not only the address:
			// `redactDeliveredMail` clears it after mailRetentionDays, an unrelated
			// window a purge must not wait on, and this phase puts the highest-value
			// payload in the system behind it — the key of a signed record. Last,
			// because it matches on the address the pending update above also used.
			await tx
				.update(outboundEmail)
				.set({ to: '', payload: {} })
				.where(eq(outboundEmail.to, row.email));
		}

		await tx
			.update(requester)
			.set({
				// Not NULL: the column is unique and NOT NULL, and two purged
				// requesters must not collide. The id is already non-identifying.
				email: `purged-${input.requesterId}@invalid`,
				name: '',
				company: '',
				companyDomain: '',
				notes: null,
				purgedAt: new Date()
			})
			.where(eq(requester.id, input.requesterId));

		// Read, nulled, and the objects deleted, all before the commit. Deleting
		// after it left the signed record in the store, named by nothing, when
		// the store failed: the purge reported done and a retry had no key to
		// find. Here a storage failure rolls the purge back and a retry finds the
		// keys again; a commit failure after the deletes is retried the same way,
		// because a missing object counts as deleted.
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

		// Inside the transaction, unlike every other delete (`OpContext.discard`):
		// an erasure that fails here fails visibly and is run again, which both
		// adapters allow, as a missing object counts as deleted. Deleted after the
		// commit, a failure would leave a signed agreement, which names the
		// person, in storage until `storage:sweep` found it a day later.
		// `isNotNull` in the query above is what makes the `!` safe here.
		for (const record of records) await input.storage.delete(record.key!);

		await recordEvent(tx, {
			action: 'requester.purged',
			// Staff are outside the requester purge and may be identified.
			actor: { type: 'staff', id: input.staffUserId },
			// A pseudonymous identifier rather than personal data: spec §10 keeps
			// requester personal data out of `subject_id`, and a UUID that no
			// longer resolves to a person is not that. The event must name what
			// was purged or it is not an audit trail.
			subjectType: 'requester',
			subjectId: input.requesterId,
			ip: input.ip ?? undefined,
			meta: { eventsPseudonymized: pseudonymized.length }
		});

		return { eventsPseudonymized: pseudonymized.length };
	});
}
