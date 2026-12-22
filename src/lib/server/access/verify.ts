import { eq } from 'drizzle-orm';
import { recordEvent } from '../audit';
import { groupByKey } from '../collections';
import {
	accessRequest,
	accessRequestDocument,
	accessRule,
	accessRuleTier,
	document,
	requester as requesterTable
} from '../db/schema';
import { consumeMagicLink } from '../identity/magic-link';
import { domainOf, upsertRequester } from '../identity/requester';
import { enqueueEmail } from '../mail/queue';
import { createGrant } from './grants';
import { labelIdsForDomain } from './labels';
import { decideFromRules } from './rules';
import { honouredTiers, requestTiers } from './scope';
import { DefaultTemplateMissing, proposeRequirements } from '../nda/requirements';
import { defaultTemplateId } from '../nda/settings';
import type { AccessRequestStatus, AccessRuleAction, ScopeTier } from '../../access-types';
import type { Db } from '../db';

export type VerificationOutcome =
	| { ok: false }
	| {
			ok: true;
			requesterId: string;
			requestId: string;
			status: Extract<AccessRequestStatus, 'pending' | 'approved' | 'denied'>;
			grantId: string | null;
	  };

export interface VerifyRequestInput {
	token: string;
	ip: string | null;
	ua: string | null;
	locale: string;
	grantTtlDays: number;
	staffNotification?: { to: string; locale: string; baseUrl: string } | null;
}

export async function verifyRequest(
	db: Db,
	input: VerifyRequestInput
): Promise<VerificationOutcome> {
	const outcome = await db.transaction(async (tx): Promise<VerificationOutcome> => {
		const link = await consumeMagicLink(tx, input.token, 'verify_request');
		if (!link?.requestId) return { ok: false };

		const [request] = await tx
			.select()
			.from(accessRequest)
			.where(eq(accessRequest.id, link.requestId))
			.limit(1);

		if (!request || request.status !== 'unverified' || !request.submittedEmail) {
			return { ok: false };
		}

		const requester = await upsertRequester(tx, {
			email: request.submittedEmail,
			name: request.submittedName ?? '',
			company: request.submittedCompany ?? '',
			locale: input.locale
		});

		const rules = await tx
			.select({
				id: accessRule.id,
				pattern: accessRule.pattern,
				action: accessRule.action,
				priority: accessRule.priority,
				requiredLabelId: accessRule.requiredLabelId
			})
			.from(accessRule);

		const tierRows = await tx
			.select({ ruleId: accessRuleTier.ruleId, tier: accessRuleTier.tier })
			.from(accessRuleTier);

		const tiersByRule = groupByKey(tierRows, (row) => row.ruleId);

		const domain = domainOf(requester.email);

		const assertedLabelIds = await labelIdsForDomain(tx, domain);

		const decision = decideFromRules(
			rules.map((rule) => ({
				...rule,
				action: rule.action as AccessRuleAction,
				tiers: (tiersByRule.get(rule.id) ?? []).map((row) => row.tier as ScopeTier)
			})),
			domain,
			assertedLabelIds
		);

		let status: Extract<AccessRequestStatus, 'pending' | 'approved' | 'denied'> =
			decision.action === 'auto_approve'
				? 'approved'
				: decision.action === 'deny'
					? 'denied'
					: 'pending';

		const requested = honouredTiers(await requestTiers(tx, request.id));
		const tiers =
			status === 'approved' ? decision.tiers.filter((tier) => requested.includes(tier)) : [];

		const named =
			status === 'approved'
				? await tx
						.select({ id: document.id, tier: document.tier })
						.from(accessRequestDocument)
						.innerJoin(document, eq(document.id, accessRequestDocument.documentId))
						.where(eq(accessRequestDocument.requestId, request.id))
				: [];

		// Goes to a person rather than being dropped from the scope.
		const aboveRule =
			status === 'approved' && named.some((doc) => !decision.tiers.includes(doc.tier as ScopeTier));

		// A pattern match may not hand out access that an agreement gates.
		const blockedBy = aboveRule
			? 'tier'
			: status === 'approved' &&
				  (await scopeNeedsAHuman(
						tx,
						named.map((doc) => doc.id),
						tiers
				  ))
				? 'requirement'
				: null;
		if (blockedBy) status = 'pending';

		// One UPDATE: `access_request_verification_check` refuses either change alone.
		await tx
			.update(accessRequest)
			.set({
				requesterId: requester.id,
				status,
				submittedEmail: null,
				submittedName: null,
				submittedCompany: null,
				decidedAt: status === 'pending' ? null : new Date(),
				reason: status === 'denied' ? 'Denied by access rule' : null
			})
			.where(eq(accessRequest.id, request.id));

		let grantId: string | null = null;

		if (status === 'approved') {
			({ grantId } = await createGrant(tx, {
				requesterId: requester.id,
				requestId: request.id,
				documentIds: named.map((doc) => doc.id),
				tiers,
				groupIds: [],
				expiresAt: new Date(Date.now() + input.grantTtlDays * 24 * 60 * 60 * 1000),
				acceptanceDueAt: null,
				termDays: input.grantTtlDays
			}));
		}

		await recordEvent(tx, {
			action: `access_request.${status}`,
			actor: { type: 'requester', id: requester.id },
			subjectType: 'access_request',
			subjectId: request.id,
			ip: input.ip ?? undefined,
			ua: input.ua ?? undefined,
			meta: {
				ruleId: decision.ruleId,
				domain,
				grantId,
				...(blockedBy ? { blockedBy } : {}),
				...(decision.labelFiltered.length > 0 ? { labelFiltered: decision.labelFiltered } : {})
			}
		});

		return { ok: true, requesterId: requester.id, requestId: request.id, status, grantId };
	});

	if (outcome.ok && outcome.status === 'pending' && input.staffNotification) {
		await enqueueEmail(db, {
			to: input.staffNotification.to,
			template: 'staff_new_request',
			locale: input.staffNotification.locale,
			payload: { url: `${input.staffNotification.baseUrl}/admin/requests/${outcome.requestId}` }
		});
	}

	return outcome;
}

export async function consumeSignInLink(
	db: Db,
	input: { token: string; ip: string | null; ua: string | null }
): Promise<{ requesterId: string } | null> {
	return db.transaction(async (tx) => {
		const link = await consumeMagicLink(tx, input.token, 'sign_in');
		if (!link?.requesterId) return null;

		// An erased person is refused: the event would record an address no second purge clears.
		// `FOR SHARE` orders this against the purge's row lock.
		const [person] = await tx
			.select({ purgedAt: requesterTable.purgedAt })
			.from(requesterTable)
			.where(eq(requesterTable.id, link.requesterId))
			.for('share');
		if (!person || person.purgedAt) return null;

		await recordEvent(tx, {
			action: 'requester.signed_in',
			actor: { type: 'requester', id: link.requesterId },
			subjectType: 'requester',
			subjectId: link.requesterId,
			ip: input.ip ?? undefined,
			ua: input.ua ?? undefined
		});

		return { requesterId: link.requesterId };
	});
}

async function scopeNeedsAHuman(
	db: Db,
	documentIds: readonly string[],
	tiers: readonly ScopeTier[]
): Promise<boolean> {
	if (documentIds.length === 0 && tiers.length === 0) return false;

	try {
		const proposal = await proposeRequirements(
			db,
			{ documentIds, tiers, groupIds: [] },
			{ defaultTemplateId: await defaultTemplateId(db) }
		);
		return proposal.length > 0;
	} catch (cause) {
		if (cause instanceof DefaultTemplateMissing) return true;
		throw cause;
	}
}
