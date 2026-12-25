import { and, asc, eq, gt, gte, inArray, isNull, or } from 'drizzle-orm';
import { accessGrant, accessGrantAcceptance, requester } from '../db/schema';
import { grantIsWaiting } from '../access/grant-state';
import { recordEvent } from '../audit';
import { unlessPurged } from '../identity/requester';
import { grantAgreements } from '../access/agreements';
import { acceptanceScopeSetting } from './settings';
import { waitingVerdict } from './waiting';
import type { AcceptanceScope } from '../../nda-types';
import type { Db } from '../db';

/** Call wherever a grant may have stopped owing anything: one acceptance can start several. */
export async function activateGrants(
	db: Db,
	requesterId: string,
	options: { scope: AcceptanceScope; locales: readonly string[]; now?: Date }
): Promise<{ activated: string[] }> {
	const now = options.now ?? new Date();

	const grants = await db
		.select({
			id: accessGrant.id,
			termDays: accessGrant.termDays,
			acceptanceDueAt: accessGrant.acceptanceDueAt
		})
		.from(accessGrant)
		.where(and(eq(accessGrant.requesterId, requesterId), grantIsWaiting()))
		// The job's sweeps lock in the same order, so the two cannot deadlock.
		.orderBy(asc(accessGrant.id));

	if (grants.length === 0) return { activated: [] };

	const agreements = await grantAgreements(
		db,
		inArray(
			accessGrant.id,
			grants.map((grant) => grant.id)
		),
		{ locales: options.locales, scope: options.scope }
	);

	const activatable = grants
		.map((grant) => ({
			...grant,
			// `access_grant_inert_check`: a waiting grant has a deadline.
			acceptanceDueAt: grant.acceptanceDueAt!,
			owed: agreements.get(grant.id)?.owed ?? [],
			deliverable: agreements.get(grant.id)?.deliverable ?? 0
		}))
		.filter((grant) => waitingVerdict(grant, now) === 'start');

	if (activatable.length === 0) return { activated: [] };

	const activated: string[] = [];

	await db.transaction(async (tx) => {
		for (const grant of activatable) {
			const lastAccepted = grant.owed.reduce<Date | null>(
				(latest, { acceptedAt }) =>
					acceptedAt && (!latest || acceptedAt > latest) ? acceptedAt : latest,
				null
			);

			const [started] = await tx
				.update(accessGrant)
				.set({
					expiresAt: new Date(now.getTime() + grant.termDays * 86_400_000),
					acceptanceDueAt: null
				})
				// Re-stated: another activation or an ending may have committed since the read above.
				.where(
					and(
						eq(accessGrant.id, grant.id),
						grantIsWaiting(),
						lastAccepted
							? or(
									gt(accessGrant.acceptanceDueAt, now),
									gte(accessGrant.acceptanceDueAt, lastAccepted)
								)
							: undefined
					)
				)
				.returning({ id: accessGrant.id });

			if (!started) continue;
			activated.push(started.id);

			await recordEvent(tx, {
				action: 'access_grant.activated',
				actor: { type: 'system', id: null },
				subjectType: 'access_grant',
				subjectId: started.id,
				meta: {
					termDays: grant.termDays,
					reason: grant.owed.length > 0 ? 'agreements_accepted' : 'no_agreement_needed',
					templateIds: grant.owed.map((agreement) => agreement.templateId)
				}
			});

			const acceptanceIds = [
				...new Set(grant.owed.flatMap(({ acceptanceId }) => (acceptanceId ? [acceptanceId] : [])))
			];

			if (acceptanceIds.length === 0) continue;

			await tx
				.insert(accessGrantAcceptance)
				.values(acceptanceIds.map((acceptanceId) => ({ grantId: grant.id, acceptanceId })))
				.onConflictDoNothing();
		}
	});

	return { activated };
}

/** Does not filter on a passed deadline: `waitingVerdict` judges it, and may still start the grant. */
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
		.where(and(grantIsWaiting(), isNull(requester.purgedAt)))
		.orderBy(asc(accessGrant.requesterId));
	if (waiting.length === 0) return { activated: [] };

	const scope = await acceptanceScopeSetting.get(db);
	const activated: string[] = [];
	for (const { requesterId } of waiting) {
		try {
			const started = await unlessPurged(db, requesterId, async (tx) => {
				const result = await activateGrants(tx, requesterId, {
					scope,
					locales: options.locales,
					now
				});
				for (const grantId of result.activated) await options.onStarted(tx, grantId);
				return result.activated;
			});
			activated.push(...(started ?? []));
		} catch (cause) {
			// Not the message: a failed query's carries its parameters, which may name a person.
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
