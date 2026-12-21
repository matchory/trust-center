import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { MAX_BULK_INVITES } from '../../admin/invite-addresses';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { getBranding } from '../content/branding';
import { accessGrant, accessRequest, requester } from '../db/schema';
import { issueMagicLink, magicLinkUrl } from '../identity/magic-link';
import { domainOf, findOrCreateInvitedRequester } from '../identity/requester';
import { enqueueEmail } from '../mail/queue';
import { activateGrants } from '../nda/activation';
import {
	DefaultTemplateMissing,
	proposeRequirements,
	recordRequirements,
	RequirementNotRenderable,
	type RequirementChoice
} from '../nda/requirements';
import {
	acceptanceDueDaysSetting,
	acceptanceScopeSetting,
	defaultTemplateSetting
} from '../nda/settings';
import { readSettings } from '../settings';
import { countGrantDocuments, countGrantScope, createGrant, grantIsLive } from './grants';
import { labelIdsForDomain } from './labels';
import { decideFromRules, listRules } from './rules';
import { allInScope, honouredTiers } from './scope';
import type { Db } from '../db';

/** An invitation the server will not send. Surfaced to staff, like DecisionRejected. */
export class InviteRejected extends Error {}

/**
 * A colleague's `deny` rule covers the address the operator typed, and they
 * have not said they know about it.
 *
 * **Not a refusal.** §9.3's rules route *submissions* to a human, and a staff
 * member typing an address in the admin area is that human — so the operator
 * keeps the authority. What they must not do is walk past a block somebody else
 * wrote without seeing it, which is what this makes impossible.
 *
 * Distinct from `InviteRejected`, which is a scope the server will not accept
 * at all: this one is answered by confirming, not by editing the form.
 *
 * The rule travels on the error so the form can name it. `note` is 500
 * characters of operator free text — it belongs on the screen it already lives
 * on and travels nowhere new, which is why `access_grant.invited` records the
 * rule's id instead.
 */
export class InviteDeniedByRule extends Error {
	constructor(readonly rule: { id: string; pattern: string; note: string | null }) {
		super(`invitation to a domain denied by access rule ${rule.id}`);
	}
}

/**
 * Why an address is not invited again: it already holds a live grant (running,
 * or waiting on an agreement), or it has a request waiting for a decision.
 */
export type InviteSkip = 'holds_grant' | 'open_request';

/**
 * The address already has access or has asked for it, so an invitation would
 * be a second grant and a second mail for one person. Not a refusal: nothing is
 * wrong with what the operator sent, and the per-address result says which of
 * the two it was. Thrown inside the invitation's transaction, so nothing is
 * created, mailed or recorded for it.
 */
export class InviteSkipped extends Error {
	constructor(readonly reason: InviteSkip) {
		super(`invitation skipped: ${reason}`);
	}
}

/**
 * Which of these addresses an invitation would skip, by the requester each
 * resolves to; an address no requester has is not in the map. A read, outside
 * any invitation's transaction: the route counts the hourly limit by it, and
 * `inviteRequester` decides again under a lock, which is the decision that
 * holds.
 */
export async function skippedInvitations(
	db: Db,
	emails: readonly string[]
): Promise<Map<string, InviteSkip>> {
	const byAddress = new Map(emails.map((email) => [email.trim().toLowerCase(), email]));
	if (byAddress.size === 0) return new Map();

	const people = await db
		.select({ id: requester.id, email: requester.email })
		.from(requester)
		.where(inArray(requester.email, [...byAddress.keys()]));
	if (people.length === 0) return new Map();
	const ids = people.map((person) => person.id);

	const [grants, requests] = await Promise.all([
		db
			.select({ requesterId: accessGrant.requesterId })
			.from(accessGrant)
			.where(and(inArray(accessGrant.requesterId, ids), grantIsLive(new Date()))),
		db
			.select({ requesterId: accessRequest.requesterId })
			.from(accessRequest)
			.where(
				and(
					inArray(accessRequest.requesterId, ids),
					inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES])
				)
			)
	]);
	const holding = new Set(grants.map((row) => row.requesterId));
	const asking = new Set(requests.map((row) => row.requesterId));

	const skipped = new Map<string, InviteSkip>();
	for (const person of people) {
		const reason = holding.has(person.id)
			? 'holds_grant'
			: asking.has(person.id)
				? 'open_request'
				: null;
		if (reason) skipped.set(byAddress.get(person.email)!, reason);
	}
	return skipped;
}

/**
 * The same question for one requester, inside an invitation's transaction and
 * after locking the requester's row: a second invitation to the same person
 * waits for the first to commit, then sees its grant. Without the lock two
 * submits would both find nothing and both invite.
 */
async function invitationSkip(tx: Db, requesterId: string): Promise<InviteSkip | null> {
	await tx
		.select({ id: requester.id })
		.from(requester)
		.where(eq(requester.id, requesterId))
		.for('update');

	const [grant] = await tx
		.select({ id: accessGrant.id })
		.from(accessGrant)
		.where(and(eq(accessGrant.requesterId, requesterId), grantIsLive(new Date())))
		.limit(1);
	if (grant) return 'holds_grant';

	const [request] = await tx
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.where(
			and(
				eq(accessRequest.requesterId, requesterId),
				inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES])
			)
		)
		.limit(1);
	return request ? 'open_request' : null;
}

export interface InviteInput {
	/** The address the operator asserts. Nobody has proven control of it yet. */
	email: string;
	name: string;
	company: string;
	/** The invitation renders in it, and it becomes the requester's locale. */
	locale: string;
	documentIds: readonly string[];
	tiers: readonly string[];
	groupIds: readonly string[];
	/** The operator's chosen term. */
	termDays: number;
	staffUserId: string;
	/**
	 * The `deny` rule the operator has seen and chosen to invite past, by id.
	 *
	 * An id rather than a boolean, so a confirmation cannot outlive the block it
	 * was given for: an operator who read one rule and ticked the box does not
	 * silently clear a different rule a colleague wrote between the two posts.
	 */
	confirmedDenyRuleId?: string | null;
	origin: Origin;
}

/**
 * Spec §9.4's other direction: the operator proactively invites a prospect.
 *
 * **An invitation mints the grant directly.** There is no `access_request` row
 * and no decision to make — the operator already made it — so `request_id` is
 * null, which is exactly the shape `access_grant.request_id`'s nullability was
 * added for. `access_request.source = 'invite'` stays unwritten as a result;
 * the enum value is unreachable and that is now deliberate rather than an
 * oversight.
 *
 * Deliberately **one recipient**. Bulk invitation is a loop over this function
 * — a transaction per invitee, so one bad address does not roll back the rest.
 *
 * The grant, its agreements, the sign-in link, the event and the mail are one
 * transaction: an invitation whose mail could not be queued is not an
 * invitation, and the address would otherwise hold access it was never told
 * of, while the operator's retry is skipped because it already does.
 *
 * It is the same act as `decideRequest` — choose a scope, freeze the
 * agreements, mint a grant, send a link — and the two must stay recognisable as
 * one pair. It cannot live in `grants.ts`, which would then import
 * `identity/requester` while that module imports `grantState` from it.
 *
 * Access rules (§9.3) still do not *decide* an invitation. They route
 * *submissions* to a human or past one; a staff member who types an address in
 * the admin area **is** that human, and a rule cannot overrule the decision it
 * exists to ask for.
 *
 * A `deny` rule is the one case that is read anyway, and it is read to warn
 * rather than to refuse: it is a colleague's block, and the operator keeps the
 * authority but must not pass it unknowingly. `confirmedDenyRuleId` is how they
 * say they have seen it, and the confirmation is recorded on the grant's event.
 *
 * An address whose requester already holds a live grant, or has a request
 * waiting for a decision, is not invited again (`InviteSkipped`): a second
 * grant and a second mail for one person is what a resent form or a paste
 * repeating last week's would otherwise produce.
 *
 * The identity this creates is **unverified** — a staff member asserted the
 * address — and the magic link is what still proves control of the mailbox.
 * `findOrCreateInvitedRequester` records why that is safe: no requester session
 * exists without the link, so nothing here is exercisable until it is followed.
 */
export async function inviteRequester(
	db: Db,
	input: InviteInput
): Promise<{
	requesterId: string;
	grantId: string;
	/** Whether the grant is waiting on an acceptance. */
	inert: boolean;
	agreementCount: number;
}> {
	const tiers = honouredTiers(input.tiers);
	const documentIds = [...new Set(input.documentIds)];
	const groupIds = [...new Set(input.groupIds)];

	if (documentIds.length === 0 && tiers.length === 0 && groupIds.length === 0) {
		throw new InviteRejected('empty scope: an invitation must grant something');
	}

	const config = getConfig();

	return db.transaction(async (tx) => {
		// First, so an address that already has access is reported as such rather
		// than warned about a rule. Resolving the address inserts a requester only
		// for an address nobody holds, which cannot be one to skip, and a skip
		// rolls the transaction back either way.
		const person = await findOrCreateInvitedRequester(tx, {
			email: input.email,
			name: input.name,
			company: input.company,
			locale: input.locale
		});

		const skip = await invitationSkip(tx, person.id);
		if (skip) throw new InviteSkipped(skip);

		// Inside the transaction, like the document re-check below: a rule written
		// while the form was open is a rule that exists, and evaluating against a
		// snapshot taken before it would confirm past nothing.
		//
		// Asked through `decideFromRules` rather than by scanning for
		// `action = 'deny'`, so priority, the tie-break, label requirements and
		// the bare-domain/wildcard distinction are the rule engine's own. A second
		// implementation here would eventually disagree with what a submission
		// from the same domain actually gets, and the disagreement would surface
		// as an operator being warned about a rule that would never have fired —
		// or worse, not warned about one that would.
		const domain = domainOf(input.email.trim());
		const rules = await listRules(tx);
		const decision = decideFromRules(rules, domain, await labelIdsForDomain(tx, domain));

		// Only `deny`. A `review` rule asks for a human and the operator is one,
		// so confirming it would be a click that means nothing.
		const deniedBy =
			decision.action === 'deny' && decision.ruleId
				? rules.find((rule) => rule.id === decision.ruleId)
				: undefined;

		if (deniedBy && input.confirmedDenyRuleId !== deniedBy.id) {
			throw new InviteDeniedByRule({
				id: deniedBy.id,
				pattern: deniedBy.pattern,
				note: deniedBy.note
			});
		}

		// The same re-check `decideRequest` performs: a document at a tier this
		// phase cannot gate, or one unpublished since the form rendered, must not
		// reach a scope.
		if (!(await allInScope(tx, documentIds))) {
			throw new InviteRejected('not grantable: one or more documents are out of scope');
		}

		const [dueDays, scope, defaultTemplateId] = await readSettings(tx, [
			acceptanceDueDaysSetting,
			acceptanceScopeSetting,
			defaultTemplateSetting
		]);

		// The proposal for the scope the operator chose, all of it required. An
		// approver may waive an agreement because they weighed a request against
		// a paper NDA already on file; an invitation weighs nothing, so v1 has no
		// waiver and cannot special-case itself out of the gate. Widening this to
		// waivers is a product decision, not a refactor.
		const requirements: RequirementChoice[] = (
			await proposeRequirements(tx, { documentIds, tiers, groupIds }, { defaultTemplateId })
		).map((templateId) => ({ templateId, disposition: 'required' as const, reason: null }));

		const inert = requirements.length > 0;

		const { grantId } = await createGrant(tx, {
			requesterId: person.id,
			// The whole point: this grant answers no request.
			requestId: null,
			documentIds,
			tiers,
			groupIds,
			termDays: input.termDays,
			// NULL means waiting on an acceptance, and the clock starts there —
			// identical to an approval, because the agreement gate does not care
			// which direction the access came from (P3.1).
			expiresAt: inert ? null : new Date(Date.now() + input.termDays * 86_400_000),
			acceptanceDueAt: inert ? new Date(Date.now() + dueDays * 86_400_000) : null
		});

		await recordRequirements(tx, grantId, requirements, input.staffUserId, {
			locales: config.locales
		});

		// §9.9's fast path, reached from this side too: an invitee who already
		// holds a valid acceptance has every requirement satisfied the moment it
		// is recorded, and their grant starts here rather than after a second
		// click-through. A no-op for everybody else.
		await activateGrants(tx, person.id, { scope });

		const { token } = await issueMagicLink(tx, {
			purpose: 'sign_in',
			requesterId: person.id,
			ttlMinutes: config.magicLinkTtlMinutes
		});

		// With the grant as the subject, because that is the row this created. No
		// email, name or company: spec §10 keeps requester personal data out of
		// `meta`, where the requester-erasure path cannot reach it. The domain is
		// the company's, the same line `access_request.*` draws.
		await recordEvent(tx, {
			action: 'access_grant.invited',
			actor: { type: 'staff', id: input.staffUserId },
			subjectType: 'access_grant',
			subjectId: grantId,
			...input.origin,
			meta: {
				domain: domainOf(person.email),
				tiers,
				groupIds,
				termDays: input.termDays,
				documentCount: documentIds.length,
				requirements: requirements.map((entry) => `${entry.templateId}:${entry.disposition}`),
				// Present only when a block was actually confirmed past, so an
				// ordinary invitation's published shape is unchanged.
				//
				// The rule's id rather than a boolean: "somebody overrode something"
				// is not an audit fact anybody can act on, and the id names *which*
				// colleague's rule it was. Not the pattern and emphatically not the
				// note — `access_rule.*` already refuses that free text for the same
				// reason, that `meta` is published permanently and can never be
				// redacted. And not the address: §10 keeps requester personal data
				// out of every column erasure cannot reach.
				...(deniedBy ? { confirmedDenyRuleId: deniedBy.id } : {})
			}
		});

		// What the invitation actually covers, asked of the grant rather than
		// counted from the form: explicit documents are one of three scope sources,
		// so an operator who invited a tier or a group named no documents at all
		// and would be telling the invitee they have nothing. An inert grant
		// confers nothing yet (`countGrantDocuments` filters on a started clock),
		// so it is asked what its scope names instead.
		const documentCount = inert
			? await countGrantScope(tx, grantId)
			: await countGrantDocuments(tx, grantId, { locales: config.locales });

		// `invite`, not `sign_in`. A bare link from an organisation the reader never
		// contacted is indistinguishable from phishing, and this is the first contact
		// a prospect has with the trust centre — so the mail names the sender, what
		// it opens, that an agreement may still be in the way, and how long the link
		// lasts. Not who sent it: the operator is internal.
		await enqueueEmail(tx, {
			to: input.email.trim().toLowerCase(),
			template: 'invite',
			locale: input.locale,
			payload: {
				url: magicLinkUrl(token, input.locale),
				organization: (await getBranding(tx)).organizationName,
				documentCount,
				linkTtlMinutes: config.magicLinkTtlMinutes
			}
		});

		return {
			requesterId: person.id,
			grantId,
			inert,
			agreementCount: requirements.length
		};
	});
}

/** Why one address of a bulk invitation was not invited. */
export type InviteRefusal = 'invalid' | 'deny' | 'scope' | 'no_default' | 'unrenderable' | 'failed';

export type InviteOutcome =
	| { email: string; status: 'invited' }
	| { email: string; status: 'refused'; reason: InviteRefusal; pattern?: string }
	| { email: string; status: 'skipped'; reason: InviteSkip };

/**
 * Bulk invitation (`INVITE-BULK`): the loop `inviteRequester`'s docstring
 * promised, and nothing more. One call per address, so each address is its own
 * transaction, its own grant, its own `access_grant.invited` event and its own
 * mail — exactly what inviting them one at a time would have written. One that
 * fails rolls back only itself, its mail included.
 *
 * Every address gets an outcome, refused ones with the reason, because partial
 * failure is the normal case here and an operator must be able to read off who
 * now holds access. That is also why an unexpected error is a `failed` line and
 * not a thrown one: thrown after twenty of fifty, it would hide the twenty that
 * were invited.
 *
 * Sequential, not concurrent: fifty parallel transactions would take the pool
 * from every other request for a form an operator submits once, and the result
 * reads in the order the addresses were pasted.
 *
 * A `deny` rule refuses the address rather than asking. Confirming past a
 * colleague's block is a decision about one address, and a checkbox covering
 * a whole paste would be a confirmation nobody read; the result names the rule,
 * and the single form is where the block can be confirmed. No name is applied:
 * a name belongs to one person.
 */
export async function inviteRequesters(
	db: Db,
	emails: readonly string[],
	shared: Omit<InviteInput, 'email' | 'name' | 'confirmedDenyRuleId'>,
	/**
	 * What the route already found skipped (`skippedInvitations`) and so did not
	 * count against the hourly limit: reported as skipped without being tried,
	 * so an address the limit did not count can never be invited.
	 */
	skipped: ReadonlyMap<string, InviteSkip> = new Map()
): Promise<InviteOutcome[]> {
	if (emails.length > MAX_BULK_INVITES) {
		throw new InviteRejected(`too many addresses: at most ${MAX_BULK_INVITES} at a time`);
	}

	const outcomes: InviteOutcome[] = [];

	for (const email of emails) {
		// 254 is the longest address a mailbox can have, as on the single form.
		if (!z.string().email().max(254).safeParse(email).success) {
			outcomes.push({ email, status: 'refused', reason: 'invalid' });
			continue;
		}

		const known = skipped.get(email);
		if (known) {
			outcomes.push({ email, status: 'skipped', reason: known });
			continue;
		}

		try {
			await inviteRequester(db, { ...shared, email, name: '', confirmedDenyRuleId: null });
			outcomes.push({ email, status: 'invited' });
		} catch (cause) {
			if (cause instanceof InviteSkipped) {
				outcomes.push({ email, status: 'skipped', reason: cause.reason });
			} else if (cause instanceof InviteDeniedByRule) {
				outcomes.push({ email, status: 'refused', reason: 'deny', pattern: cause.rule.pattern });
			} else if (cause instanceof InviteRejected) {
				outcomes.push({ email, status: 'refused', reason: 'scope' });
			} else if (cause instanceof DefaultTemplateMissing) {
				outcomes.push({ email, status: 'refused', reason: 'no_default' });
			} else if (cause instanceof RequirementNotRenderable) {
				outcomes.push({ email, status: 'refused', reason: 'unrenderable' });
			} else {
				// Logged, so the cause is not lost with the line that replaced it.
				console.error(cause);
				outcomes.push({ email, status: 'refused', reason: 'failed' });
			}
		}
	}

	return outcomes;
}
