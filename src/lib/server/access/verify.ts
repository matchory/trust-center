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
	/** How long an auto-approved grant lasts. Passed in; see `createGrant`. */
	grantTtlDays: number;
	/**
	 * Where "a new request is waiting for triage" goes (spec §11). Null when the
	 * deployment watches the queue directly — an unset address must never fail a
	 * verification.
	 */
	staffNotification?: { to: string; locale: string; baseUrl: string } | null;
}

/**
 * The whole of spec §9.2 and §9.3 in one transaction: consume the link, create
 * the identity, adopt the request, evaluate the rules, and — when they allow —
 * mint the grant. All or nothing, because a half-applied verification leaves a
 * request whose `access_request_verification_check` constraint cannot hold.
 *
 * The staff notification is queued *after* the transaction commits. A mail
 * enqueued inside one that later rolls back is a mail about a request that does
 * not exist.
 */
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

		// The sweep job may have deleted it, or it may already be verified.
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

		// One query for every rule's tiers rather than one per rule: matching is
		// a read on the verification path, and a rule table is small but not
		// bounded.
		const tierRows = await tx
			.select({ ruleId: accessRuleTier.ruleId, tier: accessRuleTier.tier })
			.from(accessRuleTier);

		const tiersByRule = groupByKey(tierRows, (row) => row.ruleId);

		const domain = domainOf(requester.email);

		// Read once, here, and nowhere else on any path that follows a recorded
		// decision (spec §5.4). `domainIsRuleMatched` is deliberately blind to
		// this — see its docstring and spec §5.6.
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

		// The scope an auto-approval would mint, resolved before the status is
		// written — because the guards below may send it to a human after all, and
		// the row must not first record an approval that never happened.
		//
		// P3.18: the rule's set bounds what its auto-approval may hand out, and
		// the request's set bounds it further. `decision.tiers` was computed and
		// never read before this phase, which made the rule's set decorative — a
		// rule permitting nothing still handed out whatever the request asked for.
		const requested = honouredTiers(await requestTiers(tx, request.id));
		const tiers =
			status === 'approved' ? decision.tiers.filter((tier) => requested.includes(tier)) : [];

		// The named documents, read here rather than when the grant is minted:
		// the guard below asks about them as well as the blanket. Only on the
		// approved branch, because a denied or reviewed verification grants
		// nothing and should not pay for the query.
		const named =
			status === 'approved'
				? await tx
						.select({ id: document.id, tier: document.tier })
						.from(accessRequestDocument)
						.innerJoin(document, eq(document.id, accessRequestDocument.documentId))
						.where(eq(accessRequestDocument.requestId, request.id))
				: [];

		// The rule's tiers bound the documents a request names, not only its
		// blanket. The person naming them is the unvetted requester, not staff, so
		// a named document above the rule's tiers is decided by a person — not
		// dropped, which would approve something other than what was asked with
		// nobody seeing why (red-team F-02).
		const aboveRule =
			status === 'approved' && named.some((doc) => !decision.tiers.includes(doc.tier as ScopeTier));

		// §10.1: a pattern match may not hand out access an agreement gates.
		// Without this, a stranger from an allow-listed domain verifies by magic
		// link, is auto-approved with nobody involved, clicks through, and holds
		// every gated document the scope covers — including, for a blanket, ones
		// published next month — for the full term. Every step is something an
		// operator configured, and nobody looked.
		//
		// Asked of the named documents as well as the blanket: a request-tier
		// document in a group that carries an agreement is gated just the same.
		//
		// This does **not** close §7.3's gap, which is about blankets a *staff*
		// approver grants. Both are needed and they answer different questions:
		// that one asks what a document requires at delivery, this one asks
		// whether a rule may decide at all.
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

		// Clearing the submitted columns and setting requesterId in the same
		// UPDATE is what satisfies access_request_verification_check.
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
				// An auto-approved decision grants no groups: §10.1 says a pattern
				// match may not hand out a blanket, and in this phase the simplest
				// correct form of that is tiers and explicit documents only.
				groupIds: [],
				expiresAt: new Date(Date.now() + input.grantTtlDays * 24 * 60 * 60 * 1000),
				// An auto-approved grant is never inert. §10.1 forbids a pattern
				// match from handing out access an agreement gates, so there is
				// nothing for it to wait on — Task 19 makes that a refusal rather
				// than an assumption.
				acceptanceDueAt: null,
				termDays: input.grantTtlDays
			}));
		}

		await recordEvent(tx, {
			action: `access_request.${status}`,
			// Now attributable: this person has proven they control the address.
			actor: { type: 'requester', id: requester.id },
			subjectType: 'access_request',
			subjectId: request.id,
			ip: input.ip ?? undefined,
			ua: input.ua ?? undefined,
			// The matched rule and the domain, so the decision is reconstructible
			// after the rules change (spec §9's domain-drift case). The domain is
			// the company's, not the person's — a personal address is not what
			// rules match on, and spec §10 keeps the address itself out of meta.
			// `blockedBy` is why a domain an operator allow-listed reached the queue
			// anyway: a named document above the rule's tiers, or an agreement. No email, name or company — spec §10.
			// `labelFiltered` names the higher-priority rules a missing label took
			// out of the running. Without it an operator debugging "why didn't the
			// customer rule fire?" sees an ordinary `review` and nothing else —
			// `ruleId` names the rule that won, and a silent non-approval is spec
			// §12.1's hardest failure to notice. Rule ids are configuration, not
			// personal data, so the audit invariant holds.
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

	// `pending` is the only outcome that needs a human, so it is the only one
	// worth waking an operator for.
	if (outcome.ok && outcome.status === 'pending' && input.staffNotification) {
		await enqueueEmail(db, {
			to: input.staffNotification.to,
			template: 'staff_new_request',
			// Rendered in the deployment's default locale: the recipient is the
			// operator, not the requester, and this phase has no per-staff locale.
			locale: input.staffNotification.locale,
			payload: { url: `${input.staffNotification.baseUrl}/admin/requests/${outcome.requestId}` }
		});
	}

	return outcome;
}

/**
 * A sign-in link, issued when staff approve or deny a request: by the time a
 * human decides, the requester's original session is long gone. It mints
 * nothing but an identity — there is no request to adopt and no rule to
 * evaluate, because both already happened at verification.
 *
 * Single-use and purpose-scoped by `consumeMagicLink`, so a `verify_request`
 * token presented here is not consumed by the attempt, and vice versa.
 */
export async function consumeSignInLink(
	db: Db,
	input: { token: string; ip: string | null; ua: string | null }
): Promise<{ requesterId: string } | null> {
	return db.transaction(async (tx) => {
		const link = await consumeMagicLink(tx, input.token, 'sign_in');
		if (!link?.requesterId) return null;

		// An erased person is refused: the event would record a fresh address that no second
		// purge could clear. `FOR SHARE` orders this against the purge's row lock.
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

/**
 * Whether the scope a rule is about to hand out — the documents the request
 * names and the blanket — carries an agreement, in which case a person
 * decides, not a pattern.
 *
 * The proposal is the same one an approver would be shown (§4.4), asked of the
 * scope the rule would mint. A tier with no documents in it proposes nothing
 * and passes; an `nda`-tier document with no default agreement configured
 * cannot be resolved at all and is refused, which is §4.4's fail-closed rule
 * reaching the same answer by a different route.
 */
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
