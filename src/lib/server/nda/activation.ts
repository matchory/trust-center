import { and, asc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { accessGrant, accessGrantAcceptance, requester } from '../db/schema';
import { owedAgreements } from '../access/grants';
import { recordEvent } from '../audit';
import { validAcceptance } from './acceptance';
import { acceptanceScope } from './settings';
import type { AcceptanceScope } from '../../nda-types';
import type { Db } from '../db';

/**
 * The predicate in full (§7.4). "Every requirement satisfied" is not
 * sufficient: three of these clauses exist to stop activation *resurrecting* a
 * grant that ended for some other reason, and one to stop it starting a term in
 * which nothing can be downloaded: a grant whose documents are all unpublished
 * or unresolvable owes nothing either (`owedAgreements`). Each has a named failure it prevents,
 * stated in `tests/unit/nda-activation.test.ts`.
 */
export function isActivatable(
	grant: {
		expiresAt: Date | null;
		revokedAt: Date | null;
		closedAt: Date | null;
		acceptanceDueAt: Date | null;
		required: readonly string[];
		/** Published documents the grant could deliver. */
		deliverable: number;
	},
	satisfied: ReadonlySet<string>,
	now: Date
): boolean {
	if (grant.expiresAt !== null) return false;
	if (grant.revokedAt !== null) return false;
	if (grant.closedAt !== null) return false;
	if (grant.acceptanceDueAt === null || grant.acceptanceDueAt <= now) return false;

	if (grant.deliverable === 0) return false;

	return grant.required.every((templateId) => satisfied.has(templateId));
}

/**
 * Start the clock on every grant of this requester's whose agreements are now
 * satisfied, and record which acceptance did it.
 *
 * A set operation rather than a per-grant call because one acceptance can
 * activate several grants — a prospect who asked twice before signing once.
 *
 * Called on acceptance, when a decision or an invitation is recorded, when the
 * requester opens their documents, and by the `grants:remind` job: the last two
 * because a grant can also stop owing anything when an operator changes a
 * group's agreement, with nobody accepting. At a decision the call *is* §9.9's
 * return-visit fast path: a requester who already holds a valid acceptance has every requirement
 * satisfied the moment `decideRequest` records them, so their grant activates
 * in the same transaction with no second click-through. There is no separate
 * fast-path code to keep in step, which is why §9.9 went two phases without an
 * entry point.
 *
 * Each activation is an audit event by the system, whichever request it ran in:
 * the person accepted, decided or looked, and those are events of their own (or
 * nothing worth one). `reason` says why the term started then.
 */
export async function activateGrants(
	db: Db,
	requesterId: string,
	options: { scope: AcceptanceScope; locales: readonly string[]; now?: Date }
): Promise<{ activated: string[] }> {
	const now = options.now ?? new Date();

	const [person] = await db
		.select({ companyDomain: requester.companyDomain })
		.from(requester)
		.where(eq(requester.id, requesterId))
		.limit(1);

	if (!person) return { activated: [] };

	// Only inert grants can activate, so the query asks for exactly those. The
	// rest of the predicate is re-applied in JS, where it is readable and where
	// its unit tests can reach it.
	const grants = await db
		.select({
			id: accessGrant.id,
			grantedAt: accessGrant.grantedAt,
			termDays: accessGrant.termDays,
			expiresAt: accessGrant.expiresAt,
			revokedAt: accessGrant.revokedAt,
			closedAt: accessGrant.closedAt,
			acceptanceDueAt: accessGrant.acceptanceDueAt
		})
		.from(accessGrant)
		.where(and(eq(accessGrant.requesterId, requesterId), isNull(accessGrant.expiresAt)))
		// The order the grants are updated in, below and in the job's sweeps.
		.orderBy(asc(accessGrant.id));

	if (grants.length === 0) return { activated: [] };

	// What each owes under the current mapping, as the download gate will ask
	// once it runs: an inert grant activates on accepting the agreement its
	// documents require today, not the one recorded when it was decided.
	const owed = await owedAgreements(
		db,
		inArray(
			accessGrant.id,
			grants.map((grant) => grant.id)
		)
	);

	// One lookup per distinct template, not per grant: two inert grants of the
	// same requester routinely require the same agreement.
	const satisfied = new Set<string>();
	const acceptanceByTemplate = new Map<string, string>();

	for (const templateId of new Set([...owed.values()].flatMap((grant) => grant.owed))) {
		const held = await validAcceptance(db, {
			requesterId,
			companyDomain: person.companyDomain,
			templateId,
			scope: options.scope,
			locales: options.locales
		});

		if (!held) continue;
		satisfied.add(templateId);
		acceptanceByTemplate.set(templateId, held.acceptanceId);
	}

	const activatable = grants
		.map((grant) => ({
			...grant,
			required: owed.get(grant.id)?.owed ?? [],
			deliverable: owed.get(grant.id)?.deliverable ?? 0
		}))
		.filter((grant) => isActivatable(grant, satisfied, now));

	if (activatable.length === 0) return { activated: [] };

	const activated: string[] = [];

	await db.transaction(async (tx) => {
		for (const grant of activatable) {
			// The clock starts now, not at approval: a prospect who took a week to
			// read the agreement does not lose a week of access (P3.1).
			const [started] = await tx
				.update(accessGrant)
				.set({
					expiresAt: new Date(now.getTime() + grant.termDays * 86_400_000),
					acceptanceDueAt: null
				})
				// Re-stated rather than trusted from the read above: two concurrent
				// activations of the same grant must not both write a clock, and a
				// grant revoked or closed since the read must not get one.
				.where(
					and(
						eq(accessGrant.id, grant.id),
						isNull(accessGrant.expiresAt),
						isNull(accessGrant.revokedAt),
						isNull(accessGrant.closedAt)
					)
				)
				.returning({ id: accessGrant.id });

			// Somebody else's activation, or an ending: not this call's to report.
			if (!started) continue;
			activated.push(started.id);

			await recordEvent(tx, {
				action: 'access_grant.activated',
				actor: { type: 'system', id: null },
				subjectType: 'access_grant',
				subjectId: started.id,
				meta: {
					termDays: grant.termDays,
					reason: grant.required.length > 0 ? 'agreements_accepted' : 'no_agreement_needed',
					templateIds: grant.required
				}
			});

			const acceptanceIds = [
				...new Set(
					grant.required.flatMap((templateId) => {
						const acceptanceId = acceptanceByTemplate.get(templateId);
						return acceptanceId ? [acceptanceId] : [];
					})
				)
			];

			if (acceptanceIds.length === 0) continue;

			// Which acceptance activated which grant is a fact about *this*
			// activation, not about the acceptance — a grant may activate months
			// after the acceptance it relies on (§12 deviation 11).
			await tx
				.insert(accessGrantAcceptance)
				.values(acceptanceIds.map((acceptanceId) => ({ grantId: grant.id, acceptanceId })))
				.onConflictDoNothing();
		}
	});

	return { activated };
}

/**
 * `activateGrants` for everybody with a grant still waiting: the job's call,
 * so a grant that stopped owing anything starts without its holder having to
 * look. A purged requester is nobody to start access for.
 *
 * `onStarted` runs in the transaction that started the grant, so what it queues
 * and the start stand or fall together. One requester whose grants cannot be
 * started is logged and passed over: the reminders and closures that follow are
 * other people's.
 */
export async function activateWaitingGrants(
	db: Db,
	options: {
		locales: readonly string[];
		onStarted: (tx: Db, grantId: string) => Promise<void>;
		now?: Date;
	}
): Promise<{ activated: string[] }> {
	const now = options.now ?? new Date();
	const waiting = await db
		.selectDistinct({ requesterId: accessGrant.requesterId })
		.from(accessGrant)
		.innerJoin(requester, eq(requester.id, accessGrant.requesterId))
		.where(
			and(
				isNull(accessGrant.expiresAt),
				isNull(accessGrant.revokedAt),
				isNull(accessGrant.closedAt),
				gt(accessGrant.acceptanceDueAt, now),
				isNull(requester.purgedAt)
			)
		)
		.orderBy(asc(accessGrant.requesterId));
	if (waiting.length === 0) return { activated: [] };

	const scope = await acceptanceScope(db);
	const activated: string[] = [];
	for (const { requesterId } of waiting) {
		try {
			const started = await db.transaction(async (tx) => {
				const result = await activateGrants(tx, requesterId, {
					scope,
					locales: options.locales,
					now
				});
				for (const grantId of result.activated) await options.onStarted(tx, grantId);
				return result.activated;
			});
			activated.push(...started);
		} catch (cause) {
			// The id and the error's kind, not its message: a failed query's
			// message carries its parameters, and this one may name a person.
			console.error(
				JSON.stringify({
					level: 'error',
					scope: 'grants:remind',
					message: 'could not start the waiting grants of a requester',
					requesterId,
					cause: cause instanceof Error ? cause.name : 'unknown'
				})
			);
		}
	}
	return { activated };
}
