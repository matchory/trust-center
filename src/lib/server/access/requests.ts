import { and, asc, desc, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { localizePath } from '../../i18n/locale';
import { recordEvent } from '../audit';
import { groupByKey } from '../collections';
import {
	accessGrant,
	accessRequest,
	accessRequestDocument,
	accessRequestTier,
	document,
	documentTranslation,
	outboundEmail,
	requester
} from '../db/schema';
import { issueMagicLink } from '../identity/magic-link';
import { domainOf, findOrCreateInvitedRequester } from '../identity/requester';
import { activateGrants } from '../nda/activation';
import { defaultTemplateId } from '../nda/settings';
import {
	DefaultTemplateMissing,
	proposeRequirements,
	recordRequirements,
	RequirementNotRenderable
} from '../nda/requirements';
import { replyToAddress } from '../mail/address';
import { enqueueEmail } from '../mail/queue';
import { countGrantDocuments, countGrantScope, createGrant, grantIsLive } from './grants';
import { labelIdsForDomain } from './labels';
import { decideFromRules, listRules } from './rules';
import { honouredTiers, PHASE_TIERS, requestTiers, setRequestTiers } from './scope';
import { isInviteAddress, MAX_BULK_INVITES } from '../../admin/invite-addresses';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import type { AccessRequestStatus, ScopeTier } from '../../access-types';
import type { RequestSegment } from '../../admin-types';
import type { AcceptanceScope } from '../../nda-types';
import type { RequirementChoice } from '../nda/requirements';
import type { Db } from '../db';
import { publishedDocument } from '../content/documents';

/** A submission the server will not accept. Never surfaced to the submitter. */
export class RequestRejected extends Error {}

export interface RequestableDocument {
	id: string;
	slug: string;
	title: string;
	/**
	 * §9.1: the form says so before somebody asks, rather than letting the first
	 * news of it be an approval mail that opens nothing.
	 */
	requiresAgreement: boolean;
}

/**
 * The only documents a prospect may put in a scope: published, and at a tier
 * this phase honours. A public document needs no request.
 */
export async function requestableDocuments(db: Db, locale: string): Promise<RequestableDocument[]> {
	const rows = await db
		.select({
			id: document.id,
			slug: document.slug,
			title: documentTranslation.title,
			tier: document.tier
		})
		.from(document)
		.leftJoin(
			documentTranslation,
			and(eq(documentTranslation.documentId, document.id), eq(documentTranslation.locale, locale))
		)
		.where(and(inArray(document.tier, [...PHASE_TIERS]), publishedDocument()))
		.orderBy(document.position);

	// A document with no translation in this locale still has to be selectable,
	// so the slug stands in — the same fallback the portal already uses.
	return rows.map((row) => ({
		id: row.id,
		slug: row.slug,
		title: row.title ?? row.slug,
		// The tier, not a resolved proposal: a group carrying an agreement gates
		// its documents too, but saying so here would need the whole proposal per
		// row on a public, uncached page. The tier is the part that is always
		// true, and the approval mail carries the rest.
		requiresAgreement: row.tier === 'nda'
	}));
}

/**
 * Whether anything at all can be asked for: the predicate `requestableDocuments`
 * filters on, as one EXISTS, because the portal layout asks on every page. With
 * nothing gated published, a request could be filed, confirmed and approved for
 * nothing, so the header's action and the request form are not offered.
 */
export async function hasRequestableDocument(db: Db): Promise<boolean> {
	const [row] = await db
		.select({ id: document.id })
		.from(document)
		.where(and(inArray(document.tier, [...PHASE_TIERS]), publishedDocument()))
		.limit(1);

	return row !== undefined;
}

export interface SubmitRequestInput {
	email: string;
	name: string;
	company: string;
	justification: string | null;
	documentIds: readonly string[];
	/** Blanket tiers: "everything at this tier". Beside the explicit documents,
	 *  never implying them. */
	tiers: readonly string[];
	/** Recorded on the requester at verification; every mail renders in it. */
	locale: string;
	/**
	 * Passed in rather than read from config, so this module needs no configured
	 * environment of its own — the route owns that lookup.
	 */
	linkTtlMinutes: number;
}

/**
 * Creates the unverified request, its scope, and its magic link in one
 * transaction, and returns the raw token for the caller to queue. Nothing
 * observable differs between a first-time and a repeat submission — spec §9.1
 * requires the response to be byte-identical whether or not the email is known.
 */
export async function submitRequest(
	db: Db,
	input: SubmitRequestInput
): Promise<{ requestId: string; magicLinkToken: string }> {
	const tiers = honouredTiers(input.tiers);

	// An empty scope is a submission that asks for nothing. A posted `nda` tier
	// reduces to nothing here, which is the same refusal Phase 2 gave a posted
	// NDA-tier document id.
	if (tiers.length === 0 && input.documentIds.length === 0) {
		throw new RequestRejected('empty scope: name at least one document or tier');
	}

	return db.transaction(async (tx) => {
		if (input.documentIds.length > 0) {
			// Inside the transaction, so a document unpublished between the check
			// and the insert cannot slip into a scope.
			const allowed = await tx
				.select({ id: document.id })
				.from(document)
				.where(
					and(
						inArray(document.id, [...input.documentIds]),
						inArray(document.tier, [...PHASE_TIERS]),
						publishedDocument()
					)
				);

			if (allowed.length !== new Set(input.documentIds).size) {
				throw new RequestRejected('not requestable: one or more documents are out of scope');
			}
		}

		const [row] = await tx
			.insert(accessRequest)
			.values({
				status: 'unverified',
				justification: input.justification,
				source: 'portal',
				submittedEmail: input.email.trim().toLowerCase(),
				submittedName: input.name.trim(),
				submittedCompany: input.company.trim()
			})
			.returning({ id: accessRequest.id });

		if (!row) throw new Error('failed to create access request');

		await setRequestTiers(tx, row.id, tiers);

		if (input.documentIds.length > 0) {
			await tx.insert(accessRequestDocument).values(
				[...new Set(input.documentIds)].map((documentId) => ({
					requestId: row.id,
					documentId
				}))
			);
		}

		const { token } = await issueMagicLink(tx, {
			purpose: 'verify_request',
			requestId: row.id,
			ttlMinutes: input.linkTtlMinutes
		});

		return { requestId: row.id, magicLinkToken: token };
	});
}

export type Decision = 'approve' | 'deny' | 'request_info';

/** A decision the server will not apply. Surfaced to staff, unlike RequestRejected. */
export class DecisionRejected extends Error {}

/**
 * "Send a question" from a form rendered before the request last changed: a
 * double submit, or a colleague's older tab. Not a `DecisionRejected`, because
 * the page answers it differently — nothing was sent, and the request as it now
 * stands is what the operator should look at before asking again.
 */
export class QuestionNotCurrent extends Error {}

export interface DecideRequestInput {
	requestId: string;
	staffUserId: string;
	decision: Decision;
	documentIds: readonly string[];
	tiers: readonly string[];
	groupIds: readonly string[];
	/** The approver's chosen term. The route resolves the default. */
	termDays: number;
	reason: string | null;
	/**
	 * The approver's choices about the agreements the decided scope carries. Only
	 * the waivers are read from it: which agreements are required is recomputed
	 * here, and a waiver naming one the scope does not carry is refused.
	 */
	requirements: readonly RequirementChoice[];
	/** How long the requester has to accept. The route resolves the setting. */
	acceptanceDueDays: number;
	/** The enabled locales, so a requirement nobody could be shown is refused. */
	locales: readonly string[];
	/**
	 * Whether an acceptance is valid per person or per company domain. Needed
	 * here only for the fast path below; the route owns the lookup.
	 */
	acceptanceScope: AcceptanceScope;
	/**
	 * `request_info` only: the request's `questionAskedAt` as the form showed it,
	 * null when it showed none. The question is written only while the request
	 * still holds this value.
	 */
	questionAskedAt?: Date | null;
	/**
	 * Writes the decision's audit event, in its transaction. Called before an
	 * approval starts a term, so the log holds the cause before the effect.
	 */
	record?: (tx: Db, decided: DecidedRequest) => Promise<void>;
}

/** What a decision settled, as its event tells it. */
export interface DecidedRequest {
	status: Extract<AccessRequestStatus, 'approved' | 'denied' | 'info_requested'>;
	grantId: string | null;
	/** What was frozen onto the grant, for the decision's event. Empty unless approved. */
	requirements: RequirementChoice[];
}

/**
 * Spec §9.4. The scope written to the grant is the *staff-chosen* one, not the
 * requested one: an approver may narrow an approval, and silently granting
 * whatever was asked for would make that control decorative.
 *
 * One transaction, because the grant and the status change are one decision. A
 * grant without its status would be invisible to the queue; a status without
 * its grant would tell a requester they have access they do not have.
 */
export async function decideRequest(
	db: Db,
	input: DecideRequestInput
): Promise<
	DecidedRequest & {
		/** Whether the grant opened at once — the return-visit fast path below. */
		active: boolean;
	}
> {
	return db.transaction(async (tx) => {
		const [request] = await tx
			.select()
			.from(accessRequest)
			.where(eq(accessRequest.id, input.requestId))
			.limit(1);

		if (!request) throw new DecisionRejected('no such request');
		if (!request.requesterId) throw new DecisionRejected('request is not verified');
		// Idempotence is not enough here: a second approval would mint a second
		// grant, so a decided request is closed to further decisions.
		if (request.status === 'approved' || request.status === 'denied') {
			throw new DecisionRejected('request is already decided');
		}

		if (input.decision === 'request_info') {
			// Deliberately leaves decidedAt and decidedByStaffId null: asking a
			// question is not a decision, and the request stays in the queue.
			//
			// One conditional statement, not the status check above: the form
			// carries the `questionAskedAt` it was rendered with, so of two submits
			// of one form only the first still matches, and the second — a double
			// click, or a colleague's older tab — mails nobody. A later question
			// from a freshly loaded page carries the new value and is asked.
			//
			// Truncated to milliseconds because that is what the value survives as
			// in a JavaScript Date and in the form; at Postgres's microseconds the
			// value a form posts back would never equal the one stored.
			//
			// `reason` is not written: it is what a denial sends, and one form posts
			// every field, so writing it here would store a drafted reason nobody
			// was sent, or blank a stored one.
			const asked = await tx
				.update(accessRequest)
				.set({
					status: 'info_requested',
					questionAskedAt: sql`date_trunc('milliseconds', now())`
				})
				.where(
					and(
						eq(accessRequest.id, request.id),
						notInArray(accessRequest.status, ['approved', 'denied']),
						input.questionAskedAt
							? eq(accessRequest.questionAskedAt, input.questionAskedAt)
							: isNull(accessRequest.questionAskedAt)
					)
				)
				.returning({ id: accessRequest.id });

			if (asked.length === 0) throw new QuestionNotCurrent();

			const decided: DecidedRequest = { status: 'info_requested', grantId: null, requirements: [] };
			await input.record?.(tx, decided);
			return { ...decided, active: false };
		}

		await withdrawPendingQuestions(tx, request.id);

		if (input.decision === 'deny') {
			await tx
				.update(accessRequest)
				.set({
					status: 'denied',
					reason: input.reason,
					decidedByStaffId: input.staffUserId,
					decidedAt: new Date()
				})
				.where(eq(accessRequest.id, request.id));

			const decided: DecidedRequest = { status: 'denied', grantId: null, requirements: [] };
			await input.record?.(tx, decided);
			return { ...decided, active: false };
		}

		const documentIds = [...new Set(input.documentIds)];
		const tiers = honouredTiers(input.tiers);
		// Deliberately NOT validated against the tiers of the documents inside
		// them. A group is the operator's own object and its membership is
		// already constrained by what they put in it; re-deriving that at
		// decision time is the recompute the design rejects.
		const groupIds = [...new Set(input.groupIds)];

		if (documentIds.length === 0 && tiers.length === 0 && groupIds.length === 0) {
			throw new DecisionRejected('empty scope: an approval must grant something');
		}

		if (documentIds.length > 0) {
			// Inside the transaction, and re-checked against the tier rather than
			// trusted from the form: a document at a tier this phase does not
			// honour cannot be approved in a phase that cannot gate it.
			const allowed = await tx
				.select({ id: document.id })
				.from(document)
				.where(
					and(
						inArray(document.id, documentIds),
						inArray(document.tier, [...PHASE_TIERS]),
						publishedDocument()
					)
				);

			if (allowed.length !== documentIds.length) {
				throw new DecisionRejected('not requestable: one or more documents are out of scope');
			}
		}

		const requirements = await confirmedRequirements(
			tx,
			{ documentIds, tiers, groupIds },
			input.requirements
		);
		const inert = requirements.some((entry) => entry.disposition === 'required');

		const { grantId } = await createGrant(tx, {
			requesterId: request.requesterId,
			requestId: request.id,
			documentIds,
			tiers,
			groupIds,
			termDays: input.termDays,
			// NULL means exactly one thing: waiting on an acceptance. The clock
			// starts at acceptance, so a prospect who takes a week to read an NDA
			// does not lose a week of access (P3.1).
			expiresAt: inert ? null : new Date(Date.now() + input.termDays * 86_400_000),
			acceptanceDueAt: inert ? new Date(Date.now() + input.acceptanceDueDays * 86_400_000) : null
		});

		await recordRequirements(tx, grantId, requirements, input.staffUserId, {
			locales: input.locales
		});

		await tx
			.update(accessRequest)
			.set({
				status: 'approved',
				decidedByStaffId: input.staffUserId,
				decidedAt: new Date(),
				reason: null
			})
			.where(eq(accessRequest.id, request.id));

		const decided: DecidedRequest = { status: 'approved', grantId, requirements };
		await input.record?.(tx, decided);

		// §9.9's return-visit fast path, and it is this call rather than a path of
		// its own: a requester who already holds a valid acceptance has every
		// requirement satisfied the moment they are recorded, so the grant
		// activates here with no second click-through. For everyone else this is
		// a no-op — `isActivatable` finds a requirement outstanding.
		const { activated } = await activateGrants(tx, request.requesterId, {
			scope: input.acceptanceScope,
			locales: input.locales
		});

		return { ...decided, active: !inert || activated.includes(grantId) };
	});
}

/**
 * What an approval freezes onto its grant: every agreement the decided scope carries, required
 * unless waived. Recomputed here rather than read from the form, so a stale form cannot leave one
 * out (red-team F-19); a waiver of one the scope does not carry is refused.
 */
async function confirmedRequirements(
	tx: Db,
	scope: { documentIds: readonly string[]; tiers: readonly string[]; groupIds: readonly string[] },
	choices: readonly RequirementChoice[]
): Promise<RequirementChoice[]> {
	let proposed: string[];
	try {
		proposed = await proposeRequirements(tx, scope, {
			defaultTemplateId: await defaultTemplateId(tx)
		});
	} catch (cause) {
		if (cause instanceof DefaultTemplateMissing) {
			throw new DecisionRejected(
				'an nda-tier document is in scope and no default agreement is set'
			);
		}
		throw cause;
	}

	const waivers = new Map(
		choices
			.filter((choice) => choice.disposition === 'waived')
			.map((choice) => [choice.templateId, choice])
	);

	for (const templateId of waivers.keys()) {
		if (!proposed.includes(templateId)) {
			throw new DecisionRejected('a waiver names an agreement the scope does not carry');
		}
	}

	return proposed.map(
		(templateId) => waivers.get(templateId) ?? { templateId, disposition: 'required', reason: null }
	);
}

/**
 * Settles every question about this request that is still waiting to be sent,
 * the way `purgeRequester` settles a pending row: out of the drain's reach, and
 * the payload — the question's only copy — gone with it.
 *
 * A deployment without `SMTP_URL` keeps a question queued indefinitely, and one
 * that configures a mail server later drains everything still pending. Without
 * this, a requester approved or denied months ago would then be asked a
 * question about that request. In the decision's transaction, so a decision
 * that rolls back withdraws nothing.
 *
 * `last_error` stays empty. The column's CHECK admits a closed set of send
 * failures and the purge's marker, and this is neither: no send was attempted.
 */
async function withdrawPendingQuestions(tx: Db, requestId: string): Promise<void> {
	await tx
		.update(outboundEmail)
		.set({ status: 'failed', payload: {} })
		.where(
			and(
				eq(outboundEmail.template, 'request_question'),
				eq(outboundEmail.status, 'pending'),
				sql`${outboundEmail.payload}->>'requestId' = ${requestId}`
			)
		);
}

/**
 * Where the requester's answer to a question goes: the staff member who asked,
 * else the deployment's staff notification address, else nowhere.
 *
 * The asker first because the question is theirs and so is the follow-up. This
 * is the one mail that names a staff member to a requester — every other
 * template deliberately does not — and it does so only in a header the
 * requester needs in order to answer at all. Nothing comes back into the app,
 * so without an address the mail must not ask for a reply: a reply to the
 * sending address may reach nobody. `null` is what tells the template so.
 */
export function questionReplyTo(
	staffEmail: string | null | undefined,
	staffNotificationEmail: string | null | undefined
): string | null {
	// Validated here, where it becomes a header, because nothing before here
	// does: an asker address that is not exactly one address is passed over as
	// a missing one is. The rail's hint reads this function too, so it names
	// the address the mail will really carry.
	return replyToAddress(staffEmail) ?? (staffNotificationEmail?.trim() || null);
}

/**
 * Queues "Send a question": the text the staff member typed, to the requester,
 * in the requester's locale. Through the queue like every other request mail,
 * so a deployment without `SMTP_URL` keeps it queued rather than failing the
 * decision.
 *
 * The payload is the question's only copy: not `audit_event.meta`, which is
 * published permanently and never redacted, and not `access_request.reason`,
 * which a requester purge leaves in place and egress ships. `purgeRequester`
 * blanks the payload, and the retention sweep does once the mail is settled.
 * `replyTo` is omitted rather than empty when there is none, so the drain and
 * the template read one condition. `requestId` is what a decision finds the
 * mail by, to withdraw it if it has not gone out — an address would also match
 * a question about the same person's other request.
 */
export async function queueQuestion(
	db: Db,
	input: { requestId: string; to: string; locale: string; question: string; replyTo: string | null }
): Promise<void> {
	await enqueueEmail(db, {
		to: input.to,
		template: 'request_question',
		locale: input.locale,
		payload: {
			requestId: input.requestId,
			question: input.question,
			...(input.replyTo ? { replyTo: input.replyTo } : {})
		}
	});
}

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
 * The invitation committed — grant, event and sign-in link — but its mail could
 * not be queued. Not a refusal: the address holds access, and an operator told
 * otherwise would invite it a second time.
 */
export class InviteMailNotQueued extends Error {
	constructor(
		readonly grantId: string,
		cause: unknown
	) {
		super(`invitation ${grantId} committed, but its mail was not queued`, { cause });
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

/**
 * One person an invitation goes to. Name and company are what the operator
 * typed for that address, empty when they typed none, and only ever written for
 * an address nobody holds yet (`findOrCreateInvitedRequester`).
 */
export interface Invitee {
	email: string;
	name: string;
	company: string;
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
	/** The operator's chosen term. The route resolves the default. */
	termDays: number;
	/** How long the invitee has to accept an agreement the scope carries. */
	acceptanceDueDays: number;
	staffUserId: string;
	/** The enabled locales, so an agreement nobody could be shown is refused. */
	locales: readonly string[];
	acceptanceScope: AcceptanceScope;
	/** Which agreement covers the `nda` tier; the route owns the lookup. */
	defaultTemplateId: string | null;
	linkTtlMinutes: number;
	/** For the sign-in link in the invitation. Passed in, as `enrich.ts` does. */
	baseUrl: string;
	/**
	 * Who the invitation says it is from. The one mail here that reaches somebody
	 * who never contacted this deployment has to name the sender, and branding is
	 * a database read the route owns — as `baseUrl` and `defaultTemplateId` are.
	 */
	organizationName: string;
	/**
	 * The `deny` rule the operator has seen and chosen to invite past, by id.
	 *
	 * An id rather than a boolean, so a confirmation cannot outlive the block it
	 * was given for: an operator who read one rule and ticked the box does not
	 * silently clear a different rule a colleague wrote between the two posts.
	 */
	confirmedDenyRuleId?: string | null;
	ip?: string | null;
	ua?: string | null;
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
 * — a transaction per invitee, so one bad address does not roll back the rest —
 * and nothing here needs to change for it.
 *
 * It lives beside `decideRequest` despite writing no request: this is the same
 * act — choose a scope, freeze the agreements, mint a grant, send a link — and
 * the two must stay recognisable as one pair. It cannot live in `grants.ts`,
 * which would then import `identity/requester` while that module imports
 * `grantState` from it.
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

	const outcome = await db.transaction(async (tx) => {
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

		if (documentIds.length > 0) {
			// The same re-check `decideRequest` performs, inside the transaction: a
			// document at a tier this phase cannot gate, or one unpublished since
			// the form rendered, must not reach a scope.
			const allowed = await tx
				.select({ id: document.id })
				.from(document)
				.where(
					and(
						inArray(document.id, documentIds),
						inArray(document.tier, [...PHASE_TIERS]),
						publishedDocument()
					)
				);

			if (allowed.length !== documentIds.length) {
				throw new InviteRejected('not grantable: one or more documents are out of scope');
			}
		}

		// The proposal for the scope the operator chose, all of it required. An
		// approver may waive an agreement because they weighed a request against
		// a paper NDA already on file; an invitation weighs nothing, so v1 has no
		// waiver and cannot special-case itself out of the gate. Widening this to
		// waivers is a product decision, not a refactor.
		const requirements: RequirementChoice[] = (
			await proposeRequirements(
				tx,
				{ documentIds, tiers, groupIds },
				{ defaultTemplateId: input.defaultTemplateId }
			)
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
			acceptanceDueAt: inert ? new Date(Date.now() + input.acceptanceDueDays * 86_400_000) : null
		});

		await recordRequirements(tx, grantId, requirements, input.staffUserId, {
			locales: input.locales
		});

		const { token } = await issueMagicLink(tx, {
			purpose: 'sign_in',
			requesterId: person.id,
			ttlMinutes: input.linkTtlMinutes
		});

		// In the transaction, so no grant can exist that nothing records — and
		// with the grant as the subject, because that is the row this created.
		// No email, name or company: spec §10 keeps requester personal data out
		// of `meta`, where the requester-erasure path cannot reach it. The domain
		// is the company's, the same line `access_request.*` draws.
		await recordEvent(tx, {
			action: 'access_grant.invited',
			actor: { type: 'staff', id: input.staffUserId },
			subjectType: 'access_grant',
			subjectId: grantId,
			ip: input.ip ?? undefined,
			ua: input.ua ?? undefined,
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

		// §9.9's fast path, reached from this side too: an invitee who already
		// holds a valid acceptance has every requirement satisfied the moment it
		// is recorded, and their grant starts here rather than after a second
		// click-through. A no-op for everybody else. After the event above, which
		// is why the term starts.
		await activateGrants(tx, person.id, {
			scope: input.acceptanceScope,
			locales: input.locales
		});

		return {
			requesterId: person.id,
			grantId,
			inert,
			agreementCount: requirements.length,
			token
		};
	});

	// Everything below runs after the commit, so a failure here is not a
	// refusal: the grant, its event and the link exist. It is thrown as
	// `InviteMailNotQueued`, carrying the grant, so a caller that reports per
	// address (`inviteRequesters`) can say "invited, mail not queued" rather
	// than "refused" about somebody who now holds access. The single form does
	// not catch it: its 500 is about the one address on the page.
	try {
		// What the invitation actually covers, asked of the grant rather than counted
		// from the form — the same choice the decision route makes, and for the same
		// reason: explicit documents are one of three scope sources, so an operator
		// who invited a tier or a group named no documents at all and would be
		// telling the invitee they have nothing.
		//
		// An inert grant confers nothing yet (`countGrantDocuments` filters on a
		// started clock), so it is asked what its scope names instead. Not the
		// form's `documentIds`: a tier or a group names none, and the mail would
		// offer "0 documents".
		const documentCount = outcome.inert
			? await countGrantScope(db, outcome.grantId)
			: await countGrantDocuments(db, outcome.grantId, { locales: input.locales });

		// After the commit, for the reason `verifyRequest` queues its notification
		// there: a mail enqueued inside a transaction that rolls back is an
		// invitation to access that does not exist.
		//
		// `invite`, not `sign_in`. A bare link from an organisation the reader never
		// contacted is indistinguishable from phishing, and this is the first contact
		// a prospect has with the trust centre — so the mail names the sender, what
		// it opens, that an agreement may still be in the way, and how long the link
		// lasts. Not who sent it: the operator is internal.
		await enqueueEmail(db, {
			to: input.email.trim().toLowerCase(),
			template: 'invite',
			locale: input.locale,
			payload: {
				url: `${input.baseUrl}${localizePath(
					`/access/verify?token=${encodeURIComponent(outcome.token)}`,
					input.locale
				)}`,
				organization: input.organizationName,
				documentCount,
				linkTtlMinutes: input.linkTtlMinutes
			}
		});
	} catch (cause) {
		throw new InviteMailNotQueued(outcome.grantId, cause);
	}

	return {
		requesterId: outcome.requesterId,
		grantId: outcome.grantId,
		inert: outcome.inert,
		agreementCount: outcome.agreementCount
	};
}

/** Why one address of a bulk invitation was not invited. */
export type InviteRefusal = 'invalid' | 'deny' | 'scope' | 'no_default' | 'unrenderable' | 'failed';

export type InviteOutcome =
	| {
			email: string;
			status: 'invited';
			/** False when the grant committed and its mail could not be queued. */
			mailQueued: boolean;
	  }
	| { email: string; status: 'refused'; reason: InviteRefusal; pattern?: string }
	| { email: string; status: 'skipped'; reason: InviteSkip };

/**
 * Bulk invitation (`INVITE-BULK`): the loop `inviteRequester`'s docstring
 * promised, and nothing more. One call per address, so each address is its own
 * transaction, its own grant, its own `access_grant.invited` event and its own
 * mail — exactly what inviting them one at a time would have written. One that
 * fails rolls back only itself.
 *
 * Every address gets an outcome, refused ones with the reason, because partial
 * failure is the normal case here and an operator must be able to read off who
 * now holds access. That is also why an unexpected error is a `failed` line and
 * not a thrown one: thrown after twenty of fifty, it would hide the twenty that
 * were invited.
 *
 * `failed` means nothing committed for that address. A failure after the commit
 * — the grant exists, the mail could not be queued — is `invited` with
 * `mailQueued: false`, because the address holds access whatever the mail did.
 *
 * Sequential, not concurrent: fifty parallel transactions would take the pool
 * from every other request for a form an operator submits once, and the result
 * reads in the order the addresses were pasted.
 *
 * A `deny` rule refuses the address rather than asking. Confirming past a
 * colleague's block is a decision about one address, and a checkbox covering
 * a whole paste would be a confirmation nobody read; the result names the rule,
 * and the single form is where the block can be confirmed. Each invitee carries
 * their own name and company: a name belongs to one person, and a company to
 * the address it was typed for, so neither is shared across the list.
 */
export async function inviteRequesters(
	db: Db,
	invitees: readonly Invitee[],
	shared: Omit<InviteInput, keyof Invitee | 'confirmedDenyRuleId'>,
	/**
	 * What the route already found skipped (`skippedInvitations`) and so did not
	 * count against the hourly limit: reported as skipped without being tried,
	 * so an address the limit did not count can never be invited.
	 */
	skipped: ReadonlyMap<string, InviteSkip> = new Map()
): Promise<InviteOutcome[]> {
	if (invitees.length > MAX_BULK_INVITES) {
		throw new InviteRejected(`too many addresses: at most ${MAX_BULK_INVITES} at a time`);
	}

	const outcomes: InviteOutcome[] = [];

	for (const invitee of invitees) {
		const { email } = invitee;
		if (!isInviteAddress(email)) {
			outcomes.push({ email, status: 'refused', reason: 'invalid' });
			continue;
		}

		const known = skipped.get(email);
		if (known) {
			outcomes.push({ email, status: 'skipped', reason: known });
			continue;
		}

		try {
			await inviteRequester(db, { ...shared, ...invitee, confirmedDenyRuleId: null });
			outcomes.push({ email, status: 'invited', mailQueued: true });
		} catch (cause) {
			if (cause instanceof InviteSkipped) {
				outcomes.push({ email, status: 'skipped', reason: cause.reason });
			} else if (cause instanceof InviteMailNotQueued) {
				console.error(cause);
				outcomes.push({ email, status: 'invited', mailQueued: false });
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

export interface AdminRequestRow {
	id: string;
	status: AccessRequestStatus;
	email: string;
	name: string;
	company: string;
	companyDomain: string;
	tiers: ScopeTier[];
	documentCount: number;
	createdAt: Date;
	decidedAt: Date | null;
	/**
	 * Null on a decided request means a rule decided it, not a person —
	 * `verify.ts`'s rule path sets `decidedAt` and never this, a staff decision
	 * sets both (spec §8.5.4). `RequestStateBadge` derives "auto-approved" from
	 * exactly that, which is why the row carries it. A staff id, not requester
	 * data, so §10 has nothing to say about it.
	 */
	decidedByStaffId: string | null;
}

// Re-exported where its server callers have always found it; defined beside the
// status list so the console's row actions can read it too.
export { OPEN_REQUEST_STATUSES };

/**
 * The statuses that mean a request is done with. `unverified` is neither this
 * nor open — the queue does not list it at all — which is why `all` in
 * `requestSegmentCounts` is a *sum* rather than a third status set.
 */
export const DECIDED_REQUEST_STATUSES = ['approved', 'denied'] as const;

/**
 * Which statuses a segment shows, or `undefined` for "every status the queue
 * lists" — which is not every status: `ne(status, 'unverified')` is not a
 * segment's to relax (spec §8.5.1).
 *
 * Here rather than in `#lib/admin-types` because the statuses are the server's
 * vocabulary and the segments are the URL's; the pills only need the names.
 */
export function statusesForSegment(
	segment: RequestSegment
): readonly AccessRequestStatus[] | undefined {
	if (segment === 'pending') return OPEN_REQUEST_STATUSES;
	if (segment === 'decided') return DECIDED_REQUEST_STATUSES;
	return undefined;
}

/**
 * What each segment pill counts.
 *
 * One grouped count, server-side, because §5.1 requires it: TanStack's faceted
 * counts exist only once JS has run, and A2 draws these numbers as part of the
 * page.
 */
export async function requestSegmentCounts(db: Db): Promise<Record<RequestSegment, number>> {
	const rows = await db
		.select({ status: accessRequest.status, count: sql<number>`count(*)::int` })
		.from(accessRequest)
		.where(ne(accessRequest.status, 'unverified'))
		.groupBy(accessRequest.status);

	// Each pill classified by the *same list its own segment queries with*, never
	// as "not the other one". `decided` was briefly `else`, which agreed with
	// `statusesForSegment` only while `ACCESS_REQUEST_STATUSES` had five members:
	// the withdrawal status §8.5.3 defers would have been counted under Decided
	// and omitted from the Decided list, and no assertion could have seen it.
	const open = new Set<string>(OPEN_REQUEST_STATUSES);
	const settled = new Set<string>(DECIDED_REQUEST_STATUSES);
	let pending = 0;
	let decided = 0;
	let all = 0;

	for (const row of rows) {
		// `all` is every row the queue lists, so a status in neither set shows up
		// under All alone — which is what the All list would do with it too.
		all += row.count;
		if (open.has(row.status)) pending += row.count;
		else if (settled.has(row.status)) decided += row.count;
	}

	return { pending, decided, all };
}

export interface OpenRequestSummary {
	count: number;
	/** Null when nothing is waiting. The tile's sub-line is its age (spec §8.1). */
	oldestAt: Date | null;
}

/**
 * What is waiting on a person, counted and dated in one statement.
 *
 * `access_request_status_idx` is `(status, created_at)`, so the count and the
 * minimum come off the same index range — the timestamp is free, and a page
 * that wants both does not pay twice.
 */
export async function openRequestSummary(db: Db): Promise<OpenRequestSummary> {
	const [row] = await db
		.select({
			count: sql<number>`count(*)::int`,
			// Read as text and constructed here, never as `sql<Date>`. A raw
			// template escapes drizzle's column type mapping, so postgres-js never
			// applies its `timestamptz` parser and the value arrives as Postgres
			// text — a `sql<Date>` annotation would simply have lied about it, and
			// `.getTime()` on the result would throw a page later.
			oldestAt: sql<string | null>`min(${accessRequest.createdAt})::text`
		})
		.from(accessRequest)
		.where(inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES]));

	// `::int` in the projection, not a bare `count(*)`: `int8` arrives as a
	// string otherwise, and this is typed `number`.
	return {
		count: row?.count ?? 0,
		oldestAt: row?.oldestAt ? new Date(row.oldestAt) : null
	};
}

/** How many requests are waiting on staff, across the deployment. Live. */
export async function openRequestCount(db: Db): Promise<number> {
	return (await openRequestSummary(db)).count;
}

/**
 * Five seconds — deliberately **not** `BACKLOG_CACHE_MS`'s minute, though this
 * memo is otherwise its twin (B1 §4.2).
 *
 * The minute next door is justified by what it measures: a stuck sink is a
 * condition measured in hours, so a minute of staleness cannot mislead. A
 * request queue is not that. What this memo has to remove is the *burst* — an
 * operator clicking through six admin screens in ten seconds paying six
 * identical counts — and five seconds removes almost all of it, because that
 * is the timescale navigation happens on.
 *
 * The minute also had a consequence found by running the suite rather than by
 * reading it: the memo lives in the server process, shared by every Playwright
 * worker, and a window longer than the whole e2e run meant a count taken before
 * a spec seeded its fixture never expired. The badge's assertion passed alone
 * and failed in the suite, which is an order-dependent test — worse than a slow
 * one. Five seconds is inside a test's patience.
 *
 * Nothing writes on this and no decision hangs off it, which is what makes
 * per-replica memory safe either way.
 */
const OPEN_REQUEST_CACHE_MS = 5_000;

let openRequestCache: { at: number; value: number } | null = null;

/** Exposed for tests; production never needs to forget the badge's answer. */
export function resetOpenRequestCache(): void {
	openRequestCache = null;
}

/**
 * The badge's number. Every admin page render calls this, so it is memoised —
 * unlike `openRequestSummary`, which the Overview's tile reads live because a
 * screen about what needs attention should not headline a stale figure
 * (spec §8.1). The two can therefore disagree for up to a window on the
 * Overview itself; that is accepted, because the layout load and the page load
 * run in parallel and neither can warm the other.
 */
export async function cachedOpenRequestCount(db: Db): Promise<number> {
	const cached = openRequestCache;
	if (cached && Date.now() - cached.at < OPEN_REQUEST_CACHE_MS) return cached.value;

	const value = await openRequestCount(db);
	openRequestCache = { at: Date.now(), value };

	return value;
}

export interface ListRequestsOptions {
	/** Which statuses to list. Omitted is every status the queue shows. */
	statuses?: readonly AccessRequestStatus[];
	/** The newest `limit` rows. Omitted lists the segment entire. */
	limit?: number;
}

/**
 * The triage queue. `unverified` rows are deliberately absent: nobody has
 * proven they control that address, there is no decision staff can make about
 * one, and listing them would put unverified email in front of an operator for
 * nothing. The sweep job deletes them.
 *
 * The status filter and the limit are pushed down to SQL rather than applied by
 * a caller, so the queue and the Overview's embedded table cannot come to
 * disagree about what the queue contains — which is what
 * `OVERVIEW-RECENT-FULL-SCAN` asked for, and what A2's segments made worth
 * doing.
 */
export async function listRequestsForAdmin(
	db: Db,
	options: ListRequestsOptions = {}
): Promise<AdminRequestRow[]> {
	const base = db
		.select({
			id: accessRequest.id,
			status: accessRequest.status,
			createdAt: accessRequest.createdAt,
			decidedAt: accessRequest.decidedAt,
			decidedByStaffId: accessRequest.decidedByStaffId,
			email: requester.email,
			name: requester.name,
			company: requester.company,
			companyDomain: requester.companyDomain
		})
		.from(accessRequest)
		.innerJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(
			// `and()` drops an `undefined` operand, so the invariant this function's
			// comment is about — `unverified` is never listed — is written once
			// rather than once per branch (precedent: `auditConditions`).
			and(
				ne(accessRequest.status, 'unverified'),
				options.statuses ? inArray(accessRequest.status, [...options.statuses]) : undefined
			)
		)
		.orderBy(desc(accessRequest.createdAt));

	// Applied conditionally rather than as a default cap: the queue lists
	// everything its segment holds — its search box filters the payload — and a
	// default cap would silently truncate that. The Overview is the one caller
	// that wants the newest few.
	const rows = await (options.limit === undefined ? base : base.limit(options.limit));

	if (rows.length === 0) return [];

	const ids = rows.map((row) => row.id);

	const [counts, tierRows] = await Promise.all([
		db
			.select({ requestId: accessRequestDocument.requestId, count: sql<number>`count(*)::int` })
			.from(accessRequestDocument)
			.where(inArray(accessRequestDocument.requestId, ids))
			.groupBy(accessRequestDocument.requestId),
		db
			.select({ requestId: accessRequestTier.requestId, tier: accessRequestTier.tier })
			.from(accessRequestTier)
			.where(inArray(accessRequestTier.requestId, ids))
			.orderBy(asc(accessRequestTier.tier))
	]);

	const countByRequest = new Map(counts.map((row) => [row.requestId, row.count]));
	const tiers = groupByKey(tierRows, (row) => row.requestId);

	return rows.map((row) => ({
		...row,
		status: row.status as AccessRequestStatus,
		tiers: (tiers.get(row.id) ?? []).map((tier) => tier.tier as ScopeTier),
		documentCount: countByRequest.get(row.id) ?? 0
	}));
}

export interface AdminRequestDetail extends AdminRequestRow {
	justification: string | null;
	reason: string | null;
	requesterId: string;
	requesterLocale: string;
	/** Erased: the purpose was the requester's own words and went with the rest. */
	requesterPurged: boolean;
	questionAskedAt: Date | null;
	/**
	 * What the prospect asked for. The approver may narrow or widen it, so the
	 * decision form pre-checks from these and posts whatever staff chose.
	 * `tiers`, inherited from the row type, is the tier half of the same answer.
	 */
	requestedDocumentIds: string[];
}

export async function getRequestForAdmin(db: Db, id: string): Promise<AdminRequestDetail | null> {
	const [row] = await db
		.select({
			id: accessRequest.id,
			status: accessRequest.status,
			justification: accessRequest.justification,
			reason: accessRequest.reason,
			createdAt: accessRequest.createdAt,
			decidedAt: accessRequest.decidedAt,
			decidedByStaffId: accessRequest.decidedByStaffId,
			questionAskedAt: accessRequest.questionAskedAt,
			requesterId: requester.id,
			email: requester.email,
			name: requester.name,
			company: requester.company,
			companyDomain: requester.companyDomain,
			requesterLocale: requester.locale,
			requesterPurgedAt: requester.purgedAt
		})
		.from(accessRequest)
		.innerJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(and(eq(accessRequest.id, id), ne(accessRequest.status, 'unverified')))
		.limit(1);

	if (!row) return null;

	const [scoped, tiers] = await Promise.all([
		db
			.select({ documentId: accessRequestDocument.documentId })
			.from(accessRequestDocument)
			.where(eq(accessRequestDocument.requestId, row.id)),
		requestTiers(db, row.id)
	]);

	const { requesterPurgedAt, ...rest } = row;
	return {
		...rest,
		requesterPurged: requesterPurgedAt !== null,
		status: row.status as AccessRequestStatus,
		tiers,
		documentCount: scoped.length,
		requestedDocumentIds: scoped.map((entry) => entry.documentId)
	};
}
