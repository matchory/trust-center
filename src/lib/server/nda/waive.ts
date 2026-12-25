import { and, asc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { announceStartedGrant } from '../access/expiry';
import { grantIsWaiting } from '../access/grant-state';
import { recordEvent, type StaffAct } from '../audit';
import type { Db } from '../db';
import { accessGrant, accessGrantNda } from '../db/schema';
import { unlessPurged } from '../identity/requester';
import { grantAgreements } from '../access/agreements';
import { activateGrants } from './activation';
import { acceptanceScopeSetting } from './settings';
import { waitingVerdict } from './waiting';

export type WaiverOutcome = 'waived' | 'missing' | 'ended' | 'not_owed';

/** Only what the grant asks for now and nobody accepted: a waiver of anything else changes nothing. */
export async function waiveGrantAgreement(
	db: Db,
	grantId: string,
	input: { templateId: string; reason: string | null },
	by: StaffAct,
	options: { locales: readonly string[]; baseUrl: string; linkTtlMinutes: number }
): Promise<WaiverOutcome> {
	const [grant] = await db
		.select({ requesterId: accessGrant.requesterId })
		.from(accessGrant)
		.where(eq(accessGrant.id, grantId));
	if (!grant) return 'missing';

	const outcome = await unlessPurged(db, grant.requesterId, async (tx): Promise<WaiverOutcome> => {
		// In id order, as every start and ending locks them: this may start the holder's other grants.
		await tx
			.select({ id: accessGrant.id })
			.from(accessGrant)
			.where(
				and(
					eq(accessGrant.requesterId, grant.requesterId),
					or(eq(accessGrant.id, grantId), grantIsWaiting())
				)
			)
			.orderBy(asc(accessGrant.id))
			.for('update');

		const [live] = await tx
			.select({ expiresAt: accessGrant.expiresAt, acceptanceDueAt: accessGrant.acceptanceDueAt })
			.from(accessGrant)
			.where(
				and(
					eq(accessGrant.id, grantId),
					isNull(accessGrant.revokedAt),
					isNull(accessGrant.closedAt),
					or(isNull(accessGrant.expiresAt), gt(accessGrant.expiresAt, sql`now()`))
				)
			);
		if (!live) return 'ended';

		const scope = await acceptanceScopeSetting.get(tx);
		const agreements = await grantAgreements(tx, eq(accessGrant.id, grantId), {
			locales: options.locales,
			scope
		});
		const { deliverable, owed: allOwed } = agreements.get(grantId) ?? { deliverable: 0, owed: [] };
		if (!live.expiresAt) {
			// `access_grant_inert_check`: a waiting grant has a deadline.
			const waiting = { acceptanceDueAt: live.acceptanceDueAt!, deliverable, owed: allOwed };
			if (waitingVerdict(waiting, new Date()) === 'close') return 'ended';
		}
		const owed = allOwed.find((row) => row.templateId === input.templateId);
		if (!owed || owed.acceptedAt) return 'not_owed';

		const waiver = { disposition: 'waived', decidedByStaffId: by.staffId, reason: input.reason };
		await tx
			.insert(accessGrantNda)
			.values({ grantId, ndaTemplateId: input.templateId, ...waiver })
			.onConflictDoUpdate({
				target: [accessGrantNda.grantId, accessGrantNda.ndaTemplateId],
				set: waiver
			});

		await recordEvent(tx, {
			action: 'access_grant.agreement_waived',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'access_grant',
			subjectId: grantId,
			ip: by.ip,
			ua: by.ua,
			meta: { templateId: input.templateId }
		});

		const { activated } = await activateGrants(tx, grant.requesterId, {
			scope,
			locales: options.locales
		});
		for (const id of activated) await announceStartedGrant(tx, id, options);

		return 'waived';
	});

	return outcome ?? 'ended';
}
