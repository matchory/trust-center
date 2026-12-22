import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { recordEvent } from '../audit';
import { groupByKey } from '../collections';
import {
	accessGrant,
	accessRequest,
	accessRequestDocument,
	accessRequestTier,
	auditEvent,
	document,
	documentTranslation,
	outboundEmail,
	requester,
	staffUser
} from '../db/schema';
import { issueMagicLink, magicLinkUrl } from '../identity/magic-link';
import { domainOf, findOrCreateInvitedRequester, unlessPurged } from '../identity/requester';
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
import { announceStartedGrant } from './expiry';
import { countGrantDocuments, countGrantScope, createGrant, grantIsLive } from './grants';
import { closedByErasure } from './erasure';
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

export class RequestRejected extends Error {}

export interface RequestableDocument {
	id: string;
	slug: string;
	title: string;
	requiresAgreement: boolean;
}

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

	return rows.map((row) => ({
		id: row.id,
		slug: row.slug,
		title: row.title ?? row.slug,
		requiresAgreement: row.tier === 'nda'
	}));
}

export interface SubmitRequestInput {
	email: string;
	name: string;
	company: string;
	justification: string | null;
	documentIds: readonly string[];
	tiers: readonly string[];
	locale: string;
	linkTtlMinutes: number;
}

/** The response must not reveal whether the address is known. */
export async function submitRequest(
	db: Db,
	input: SubmitRequestInput
): Promise<{ requestId: string; magicLinkToken: string }> {
	const tiers = honouredTiers(input.tiers);

	if (tiers.length === 0 && input.documentIds.length === 0) {
		throw new RequestRejected('empty scope: name at least one document or tier');
	}

	return db.transaction(async (tx) => {
		if (input.documentIds.length > 0) {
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

export class DecisionRejected extends Error {}

export class QuestionNotCurrent extends Error {}

export interface DecideRequestInput {
	requestId: string;
	staffUserId: string;
	decision: Decision;
	documentIds: readonly string[];
	tiers: readonly string[];
	groupIds: readonly string[];
	termDays: number;
	reason: string | null;
	requirements: readonly RequirementChoice[];
	acceptanceDueDays: number;
	locales: readonly string[];
	acceptanceScope: AcceptanceScope;
	questionAskedAt?: Date | null;
	/** Writes the audit event in the decision's transaction, before the term's own event. */
	record?: (tx: Db, decided: DecidedRequest) => Promise<void>;
}

export interface DecidedRequest {
	status: Extract<AccessRequestStatus, 'approved' | 'denied' | 'info_requested'>;
	grantId: string | null;
	requirements: RequirementChoice[];
}

export async function decideRequest(
	db: Db,
	input: DecideRequestInput
): Promise<
	DecidedRequest & {
		active: boolean;
		/** Earlier approvals this decision started, which nothing else announces. */
		alsoStarted: string[];
	}
> {
	const [asked] = await db
		.select({ requesterId: accessRequest.requesterId })
		.from(accessRequest)
		.where(eq(accessRequest.id, input.requestId))
		.limit(1);

	if (!asked) throw new DecisionRejected('no such request');
	const { requesterId } = asked;
	if (!requesterId) throw new DecisionRejected('request is not verified');

	// The person's row before the request's, as an erasure takes them, or the two can deadlock.
	const outcome = await unlessPurged(db, requesterId, async (tx) => {
		const [request] = await tx
			.select({ id: accessRequest.id, status: accessRequest.status })
			.from(accessRequest)
			.where(eq(accessRequest.id, input.requestId))
			.for('update');

		if (!request || request.status === 'approved' || request.status === 'denied') {
			throw new DecisionRejected('request is already decided');
		}

		if (input.decision === 'request_info') {
			// Matches the `questionAskedAt` the form was rendered with: a double submit mails nobody.
			// Truncated to milliseconds, which is all a JavaScript Date and the form carry.
			const asked = await tx
				.update(accessRequest)
				.set({
					status: 'info_requested',
					questionAskedAt: sql`date_trunc('milliseconds', now())`
				})
				.where(
					and(
						eq(accessRequest.id, request.id),
						input.questionAskedAt
							? eq(accessRequest.questionAskedAt, input.questionAskedAt)
							: isNull(accessRequest.questionAskedAt)
					)
				)
				.returning({ id: accessRequest.id });

			if (asked.length === 0) throw new QuestionNotCurrent();

			const decided: DecidedRequest = { status: 'info_requested', grantId: null, requirements: [] };
			await input.record?.(tx, decided);
			return { ...decided, active: false, alsoStarted: [] };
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
			return { ...decided, active: false, alsoStarted: [] };
		}

		const documentIds = [...new Set(input.documentIds)];
		const tiers = honouredTiers(input.tiers);
		const groupIds = [...new Set(input.groupIds)];

		if (documentIds.length === 0 && tiers.length === 0 && groupIds.length === 0) {
			throw new DecisionRejected('empty scope: an approval must grant something');
		}

		if (documentIds.length > 0) {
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
			requesterId,
			requestId: request.id,
			documentIds,
			tiers,
			groupIds,
			termDays: input.termDays,
			// NULL means waiting on an acceptance, which is when the clock starts.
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

		// A requester who already holds a valid acceptance starts at once.
		const { activated } = await activateGrants(tx, requesterId, {
			scope: input.acceptanceScope,
			locales: input.locales
		});

		return {
			...decided,
			active: !inert || activated.includes(grantId),
			alsoStarted: activated.filter((id) => id !== grantId)
		};
	});

	if (!outcome) throw new DecisionRejected('the requester was erased');
	return outcome;
}

/** Recomputed rather than read from the form, so a stale form cannot leave an agreement out. */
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

/** Without `SMTP_URL` a question stays queued, and would be sent long after the decision. */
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
 * `purgeRequester` closes the person's own; without `by`, the job closes what a version that did
 * not do so left open.
 */
export async function closeErasedRequests(
	db: Db,
	by?: { requesterId: string; staffUserId: string; ip: string | null }
): Promise<void> {
	await db.transaction(async (tx) => {
		const closed = await tx
			.update(accessRequest)
			.set({
				status: 'denied',
				decidedAt: new Date(),
				// Without a staff id the decision would read as an access rule's.
				decidedByStaffId:
					by?.staffUserId ??
					sql`(
						SELECT ${staffUser.id} FROM ${auditEvent}
						INNER JOIN ${staffUser} ON ${staffUser.id}::text = ${auditEvent.actorId}
						WHERE ${auditEvent.action} = 'requester.purged'
						  AND ${auditEvent.subjectId} = ${accessRequest.requesterId}::text
						LIMIT 1
					)`
			})
			.where(
				and(
					inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES]),
					inArray(
						accessRequest.requesterId,
						tx
							.select({ id: requester.id })
							.from(requester)
							.where(
								and(
									isNotNull(requester.purgedAt),
									by ? eq(requester.id, by.requesterId) : undefined
								)
							)
					)
				)
			)
			.returning({ id: accessRequest.id });

		for (const { id } of closed) {
			await recordEvent(tx, {
				action: 'access_request.closed',
				actor: by ? { type: 'staff', id: by.staffUserId } : { type: 'system', id: null },
				subjectType: 'access_request',
				subjectId: id,
				ip: by?.ip ?? undefined
			});
		}
	});
}

/** `null` tells the template not to ask for a reply, which could reach nobody. */
export function questionReplyTo(
	staffEmail: string | null | undefined,
	staffNotificationEmail: string | null | undefined
): string | null {
	return replyToAddress(staffEmail) ?? (staffNotificationEmail?.trim() || null);
}

/** The payload is the only copy: audit `meta` is never redacted and `reason` survives a purge. */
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

export class InviteRejected extends Error {}

export class InviteDeniedByRule extends Error {
	constructor(readonly rule: { id: string; pattern: string; note: string | null }) {
		super(`invitation to a domain denied by access rule ${rule.id}`);
	}
}

export class InviteMailNotQueued extends Error {
	constructor(
		readonly grantId: string,
		cause: unknown
	) {
		super(`invitation ${grantId} committed, but its mail was not queued`, { cause });
	}
}

export type InviteSkip = 'holds_grant' | 'open_request';

export class InviteSkipped extends Error {
	constructor(readonly reason: InviteSkip) {
		super(`invitation skipped: ${reason}`);
	}
}

/** Advisory: `inviteRequester` decides again under a lock. */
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

/** Locks the requester's row, so a concurrent second invitation sees the first one's grant. */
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

/** Name and company are written only for an address nobody holds yet. */
export interface Invitee {
	email: string;
	name: string;
	company: string;
}

export interface InviteInput {
	email: string;
	name: string;
	company: string;
	locale: string;
	documentIds: readonly string[];
	tiers: readonly string[];
	groupIds: readonly string[];
	termDays: number;
	acceptanceDueDays: number;
	staffUserId: string;
	locales: readonly string[];
	acceptanceScope: AcceptanceScope;
	defaultTemplateId: string | null;
	linkTtlMinutes: number;
	baseUrl: string;
	organizationName: string;
	/** An id, not a boolean: a confirmation must not clear a different rule written since. */
	confirmedDenyRuleId?: string | null;
	ip?: string | null;
	ua?: string | null;
}

export async function inviteRequester(
	db: Db,
	input: InviteInput
): Promise<{
	requesterId: string;
	grantId: string;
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
		const person = await findOrCreateInvitedRequester(tx, {
			email: input.email,
			name: input.name,
			company: input.company,
			locale: input.locale
		});

		const skip = await invitationSkip(tx, person.id);
		if (skip) throw new InviteSkipped(skip);

		const domain = domainOf(input.email.trim());
		const rules = await listRules(tx);
		const decision = decideFromRules(rules, domain, await labelIdsForDomain(tx, domain));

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
			requestId: null,
			documentIds,
			tiers,
			groupIds,
			termDays: input.termDays,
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

		// No email, name or company: erasure cannot reach `meta`.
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
				// The id, not the pattern or note: `meta` is published and never redacted.
				...(deniedBy ? { confirmedDenyRuleId: deniedBy.id } : {})
			}
		});

		// After the event above, which is why the term starts.
		const { activated } = await activateGrants(tx, person.id, {
			scope: input.acceptanceScope,
			locales: input.locales
		});
		for (const id of activated) {
			if (id !== grantId) await announceStartedGrant(tx, id, input);
		}

		return {
			requesterId: person.id,
			grantId,
			inert,
			agreementCount: requirements.length,
			token
		};
	});

	// The grant is committed, so a failure from here on is not a refusal.
	try {
		// An inert grant confers nothing yet, so its scope is counted instead.
		const documentCount = outcome.inert
			? await countGrantScope(db, outcome.grantId)
			: await countGrantDocuments(db, outcome.grantId, { locales: input.locales });

		await enqueueEmail(db, {
			to: input.email.trim().toLowerCase(),
			template: 'invite',
			locale: input.locale,
			payload: {
				url: magicLinkUrl(input.baseUrl, input.locale, {
					token: outcome.token,
					purpose: 'sign_in'
				}),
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

export type InviteRefusal = 'invalid' | 'deny' | 'scope' | 'no_default' | 'unrenderable' | 'failed';

export type InviteOutcome =
	| {
			email: string;
			status: 'invited';
			mailQueued: boolean;
	  }
	| { email: string; status: 'refused'; reason: InviteRefusal; pattern?: string }
	| { email: string; status: 'skipped'; reason: InviteSkip };

/** Sequential, so a long list does not take the connection pool from other requests. */
export async function inviteRequesters(
	db: Db,
	invitees: readonly Invitee[],
	shared: Omit<InviteInput, keyof Invitee | 'confirmedDenyRuleId'>,
	/** Not counted against the hourly limit, so these must not be invited. */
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
	/** Null on a decided request means a rule decided it. */
	decidedByStaffId: string | null;
	closedByErasure: boolean;
}

export { OPEN_REQUEST_STATUSES };

export const DECIDED_REQUEST_STATUSES = ['approved', 'denied'] as const;

export function statusesForSegment(
	segment: RequestSegment
): readonly AccessRequestStatus[] | undefined {
	if (segment === 'pending') return OPEN_REQUEST_STATUSES;
	if (segment === 'decided') return DECIDED_REQUEST_STATUSES;
	return undefined;
}

export async function requestSegmentCounts(db: Db): Promise<Record<RequestSegment, number>> {
	const rows = await db
		.select({ status: accessRequest.status, count: sql<number>`count(*)::int` })
		.from(accessRequest)
		.where(ne(accessRequest.status, 'unverified'))
		.groupBy(accessRequest.status);

	const open = new Set<string>(OPEN_REQUEST_STATUSES);
	const settled = new Set<string>(DECIDED_REQUEST_STATUSES);
	let pending = 0;
	let decided = 0;
	let all = 0;

	for (const row of rows) {
		all += row.count;
		if (open.has(row.status)) pending += row.count;
		else if (settled.has(row.status)) decided += row.count;
	}

	return { pending, decided, all };
}

export interface OpenRequestSummary {
	count: number;
	oldestAt: Date | null;
}

export async function openRequestSummary(db: Db): Promise<OpenRequestSummary> {
	const [row] = await db
		.select({
			count: sql<number>`count(*)::int`,
			// Not `sql<Date>`: a raw template skips drizzle's type mapping, so this arrives as text.
			oldestAt: sql<string | null>`min(${accessRequest.createdAt})::text`
		})
		.from(accessRequest)
		.where(inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES]));

	return {
		count: row?.count ?? 0,
		oldestAt: row?.oldestAt ? new Date(row.oldestAt) : null
	};
}

export async function openRequestCount(db: Db): Promise<number> {
	return (await openRequestSummary(db)).count;
}

/** Short because the memo is per process: a longer one makes the e2e badge check order-dependent. */
const OPEN_REQUEST_CACHE_MS = 5_000;

let openRequestCache: { at: number; value: number } | null = null;

export function resetOpenRequestCache(): void {
	openRequestCache = null;
}

export async function cachedOpenRequestCount(db: Db): Promise<number> {
	const cached = openRequestCache;
	if (cached && Date.now() - cached.at < OPEN_REQUEST_CACHE_MS) return cached.value;

	const value = await openRequestCount(db);
	openRequestCache = { at: Date.now(), value };

	return value;
}

export interface ListRequestsOptions {
	statuses?: readonly AccessRequestStatus[];
	limit?: number;
}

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
			companyDomain: requester.companyDomain,
			closedByErasure
		})
		.from(accessRequest)
		.innerJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(
			and(
				ne(accessRequest.status, 'unverified'),
				options.statuses ? inArray(accessRequest.status, [...options.statuses]) : undefined
			)
		)
		.orderBy(desc(accessRequest.createdAt));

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
	requesterPurged: boolean;
	questionAskedAt: Date | null;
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
			requesterPurgedAt: requester.purgedAt,
			closedByErasure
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
