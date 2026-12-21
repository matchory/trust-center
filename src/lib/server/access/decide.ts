import { and, eq, isNull, notInArray, sql } from 'drizzle-orm';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import { accessRequest, outboundEmail, requester } from '../db/schema';
import { issueMagicLink, magicLinkUrl } from '../identity/magic-link';
import { replyToAddress } from '../mail/address';
import { enqueueEmail } from '../mail/queue';
import { activateGrants } from '../nda/activation';
import {
	DefaultTemplateMissing,
	proposeRequirements,
	recordRequirements,
	type RequirementChoice
} from '../nda/requirements';
import {
	acceptanceDueDaysSetting,
	acceptanceScopeSetting,
	defaultTemplateSetting
} from '../nda/settings';
import { readSettings } from '../settings';
import { countGrantDocuments, createGrant, grantDefaultDaysSetting } from './grants';
import { allInScope, honouredTiers } from './scope';
import type { AccessRequestStatus } from '../../access-types';
import type { Db } from '../db';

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
	/** The decider. `email` is where a question's answer is sent. */
	staff: { id: string; email?: string | null };
	decision: Decision;
	documentIds: readonly string[];
	tiers: readonly string[];
	groupIds: readonly string[];
	/** The approver's chosen term; null takes the deployment's default. */
	termDays: number | null;
	/** What a denial tells the requester. */
	reason: string | null;
	/** `request_info` only: the text mailed to the requester. */
	question?: string;
	/**
	 * The approver's choices about the agreements the decided scope carries. Only
	 * the waivers are read from it: which agreements are required is recomputed
	 * here, and a waiver naming one the scope does not carry is refused.
	 */
	requirements: readonly RequirementChoice[];
	/**
	 * `request_info` only: the request's `questionAskedAt` as the form showed it,
	 * null when it showed none. The question is written only while the request
	 * still holds this value.
	 */
	questionAskedAt?: Date | null;
	origin: Origin;
}

export interface DecisionOutcome {
	status: AccessRequestStatus;
	grantId: string | null;
	/** Whether the grant opened at once — the return-visit fast path below. */
	active: boolean;
	/** What was frozen onto the grant, for the decision's event. Empty unless approved. */
	requirements: RequirementChoice[];
}

/**
 * Spec §9.4: a person decides a request. The scope written to the grant is the
 * *staff-chosen* one, not the requested one: an approver may narrow an
 * approval, and silently granting whatever was asked for would make that
 * control decorative.
 *
 * One transaction around the decision, its grant, its event and its mail. A
 * grant without its status would be invisible to the queue; a status without
 * its grant would tell a requester they have access they do not have; an event
 * without its decision is a line in an append-only log about something that
 * never happened. And a decision whose mail could not be queued would stand
 * with nobody told, while the operator's retry is refused as already decided.
 *
 * Null for a request that does not exist or was never verified.
 */
export async function decideRequest(
	db: Db,
	input: DecideRequestInput
): Promise<DecisionOutcome | null> {
	const documentIds = [...new Set(input.documentIds)];
	const tiers = honouredTiers(input.tiers);
	// Deliberately NOT validated against the tiers of the documents inside
	// them. A group is the operator's own object and its membership is
	// already constrained by what they put in it; re-deriving that at
	// decision time is the recompute the design rejects.
	const groupIds = [...new Set(input.groupIds)];

	return db.transaction(async (tx) => {
		// Locked, so of two approvals of one request the second waits and then
		// finds it decided rather than minting a second grant.
		const [request] = await tx
			.select({
				id: accessRequest.id,
				status: accessRequest.status,
				requesterId: accessRequest.requesterId,
				email: requester.email,
				locale: requester.locale,
				companyDomain: requester.companyDomain
			})
			.from(accessRequest)
			.leftJoin(requester, eq(requester.id, accessRequest.requesterId))
			.where(eq(accessRequest.id, input.requestId))
			.for('update', { of: accessRequest });

		// An unverified request is not one the queue lists, so to a decision it
		// does not exist either.
		if (!request?.requesterId || !request.email || !request.locale) return null;
		// Idempotence is not enough here: a second approval would mint a second
		// grant, so a decided request is closed to further decisions.
		if (request.status === 'approved' || request.status === 'denied') {
			throw new DecisionRejected('request is already decided');
		}

		const [dueDays, scope, defaultTemplate, defaultTermDays] = await readSettings(tx, [
			acceptanceDueDaysSetting,
			acceptanceScopeSetting,
			defaultTemplateSetting,
			grantDefaultDaysSetting
		]);
		const termDays = input.termDays ?? defaultTermDays;

		let outcome: DecisionOutcome;
		if (input.decision === 'request_info') {
			outcome = await askQuestion(tx, request.id, input.questionAskedAt ?? null);
		} else {
			await withdrawPendingQuestions(tx, request.id);
			outcome =
				input.decision === 'deny'
					? await deny(tx, request.id, input)
					: await approve(tx, {
							requestId: request.id,
							requesterId: request.requesterId,
							staffId: input.staff.id,
							scope: { documentIds, tiers, groupIds },
							choices: input.requirements,
							termDays,
							dueDays,
							acceptanceScope: scope,
							defaultTemplateId: defaultTemplate
						});
		}

		await recordEvent(tx, {
			action: `access_request.${outcome.status}`,
			actor: { type: 'staff', id: input.staff.id },
			subjectType: 'access_request',
			subjectId: request.id,
			...input.origin,
			// No email, name, or company: spec §10 keeps requester personal data out
			// of meta. The domain is the company's, and it is what rules match on.
			meta: {
				domain: request.companyDomain,
				grantId: outcome.grantId,
				tiers,
				groupIds,
				termDays,
				documentCount: documentIds.length,
				// Which agreements were required and which excused is the part of a
				// decision an auditor asks about. Template ids are the company's own
				// objects, not the requester's data. What the decision froze, not what
				// the form posted: the two differ for a stale form.
				requirements: outcome.requirements.map(
					(entry) => `${entry.templateId}:${entry.disposition}`
				)
			}
		});

		const to = { requesterId: request.requesterId, email: request.email, locale: request.locale };
		if (outcome.status === 'info_requested') {
			await queueQuestion(tx, {
				requestId: request.id,
				to: to.email,
				locale: to.locale,
				// Not `reason`. `access_request.reason` outlives a requester purge and
				// egress ships it; the question lives only in its queued mail, whose
				// payload a purge blanks, as the retention sweep does once the mail
				// has been sent.
				question: input.question ?? '',
				replyTo: questionReplyTo(input.staff.email, getConfig().mail.staffNotificationEmail)
			});
		} else {
			await notifyRequester(tx, to, outcome, { termDays, reason: input.reason });
		}

		return outcome;
	});
}

/**
 * Deliberately leaves decidedAt and decidedByStaffId null: asking a question is
 * not a decision, and the request stays in the queue.
 *
 * One conditional statement: the form carries the `questionAskedAt` it was
 * rendered with, so of two submits of one form only the first still matches,
 * and the second — a double click, or a colleague's older tab — mails nobody. A
 * later question from a freshly loaded page carries the new value and is asked.
 *
 * Truncated to milliseconds because that is what the value survives as in a
 * JavaScript Date and in the form; at Postgres's microseconds the value a form
 * posts back would never equal the one stored.
 *
 * `reason` is not written: it is what a denial sends, and one form posts every
 * field, so writing it here would store a drafted reason nobody was sent, or
 * blank a stored one.
 */
async function askQuestion(
	tx: Db,
	requestId: string,
	questionAskedAt: Date | null
): Promise<DecisionOutcome> {
	const asked = await tx
		.update(accessRequest)
		.set({ status: 'info_requested', questionAskedAt: sql`date_trunc('milliseconds', now())` })
		.where(
			and(
				eq(accessRequest.id, requestId),
				notInArray(accessRequest.status, ['approved', 'denied']),
				questionAskedAt
					? eq(accessRequest.questionAskedAt, questionAskedAt)
					: isNull(accessRequest.questionAskedAt)
			)
		)
		.returning({ id: accessRequest.id });

	if (asked.length === 0) throw new QuestionNotCurrent();

	return { status: 'info_requested', grantId: null, active: false, requirements: [] };
}

async function deny(
	tx: Db,
	requestId: string,
	input: Pick<DecideRequestInput, 'reason' | 'staff'>
): Promise<DecisionOutcome> {
	await tx
		.update(accessRequest)
		.set({
			status: 'denied',
			reason: input.reason,
			decidedByStaffId: input.staff.id,
			decidedAt: new Date()
		})
		.where(eq(accessRequest.id, requestId));

	return { status: 'denied', grantId: null, active: false, requirements: [] };
}

async function approve(
	tx: Db,
	input: {
		requestId: string;
		requesterId: string;
		staffId: string;
		scope: { documentIds: string[]; tiers: ReturnType<typeof honouredTiers>; groupIds: string[] };
		choices: readonly RequirementChoice[];
		termDays: number;
		dueDays: number;
		acceptanceScope: Parameters<typeof activateGrants>[2]['scope'];
		defaultTemplateId: string | null;
	}
): Promise<DecisionOutcome> {
	const { documentIds, tiers, groupIds } = input.scope;

	if (documentIds.length === 0 && tiers.length === 0 && groupIds.length === 0) {
		throw new DecisionRejected('empty scope: an approval must grant something');
	}

	// Re-checked against the tier rather than trusted from the form: a document
	// at a tier this phase does not honour cannot be approved in a phase that
	// cannot gate it.
	if (!(await allInScope(tx, documentIds))) {
		throw new DecisionRejected('not requestable: one or more documents are out of scope');
	}

	const requirements = await confirmedRequirements(
		tx,
		input.scope,
		input.choices,
		input.defaultTemplateId
	);
	const inert = requirements.some((entry) => entry.disposition === 'required');

	const { grantId } = await createGrant(tx, {
		requesterId: input.requesterId,
		requestId: input.requestId,
		documentIds,
		tiers,
		groupIds,
		termDays: input.termDays,
		// NULL means exactly one thing: waiting on an acceptance. The clock
		// starts at acceptance, so a prospect who takes a week to read an NDA
		// does not lose a week of access (P3.1).
		expiresAt: inert ? null : new Date(Date.now() + input.termDays * 86_400_000),
		acceptanceDueAt: inert ? new Date(Date.now() + input.dueDays * 86_400_000) : null
	});

	await recordRequirements(tx, grantId, requirements, input.staffId, {
		locales: getConfig().locales
	});

	// §9.9's return-visit fast path, and it is this call rather than a path of
	// its own: a requester who already holds a valid acceptance has every
	// requirement satisfied the moment they are recorded, so the grant
	// activates here with no second click-through. For everyone else this is
	// a no-op — `isActivatable` finds a requirement outstanding.
	const { activated } = await activateGrants(tx, input.requesterId, {
		scope: input.acceptanceScope
	});

	await tx
		.update(accessRequest)
		.set({
			status: 'approved',
			decidedByStaffId: input.staffId,
			decidedAt: new Date(),
			reason: null
		})
		.where(eq(accessRequest.id, input.requestId));

	return {
		status: 'approved',
		grantId,
		active: !inert || activated.includes(grantId),
		requirements
	};
}

/**
 * What an approval freezes onto its grant: every agreement the decided scope carries, required
 * unless waived. Recomputed here rather than read from the form, so a stale form cannot leave one
 * out (red-team F-19); a waiver of one the scope does not carry is refused.
 */
async function confirmedRequirements(
	tx: Db,
	scope: { documentIds: readonly string[]; tiers: readonly string[]; groupIds: readonly string[] },
	choices: readonly RequirementChoice[],
	defaultTemplateId: string | null
): Promise<RequirementChoice[]> {
	let proposed: string[];
	try {
		proposed = await proposeRequirements(tx, scope, { defaultTemplateId });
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
 * The mail a decision produces carries a `sign_in` magic link rather than a
 * bare portal URL. By the time a human decides, the requester's session from
 * verification is long gone, and a link to a page that bounces them to the
 * request form is not a notification of approval.
 */
async function notifyRequester(
	tx: Db,
	to: { requesterId: string; email: string; locale: string },
	outcome: DecisionOutcome,
	input: { termDays: number; reason: string | null }
): Promise<void> {
	const config = getConfig();

	// An approval with something outstanding is not "your access is ready" —
	// the requester's next step is an agreement, and the mail has to say so.
	// Asked of the grant, not of the form: a returning requester whose earlier
	// acceptance already covers the agreement has an open grant now, and
	// "please read and accept" would send them to a step that is done.
	const template =
		outcome.status === 'denied'
			? 'request_denied'
			: outcome.active
				? 'request_approved'
				: 'request_acceptance_required';

	const { token } = await issueMagicLink(tx, {
		purpose: 'sign_in',
		requesterId: to.requesterId,
		ttlMinutes: config.magicLinkTtlMinutes
	});

	await enqueueEmail(tx, {
		to: to.email,
		template,
		// The requester's locale, recorded at verification — not the operator's.
		// A German prospect who used the German portal must not get English mail.
		locale: to.locale,
		payload: {
			url: magicLinkUrl(token, to.locale),
			// What the grant actually covers, asked of the grant. The form's
			// document list is only one of three scope sources, so counting it
			// would tell a requester granted a tier or a group that they have
			// nothing.
			//
			// An inert grant confers nothing yet — `countGrantDocuments` filters
			// `expires_at > now()` — and the acceptance-required body names no
			// count, because the form's list misses tiers and groups.
			documentCount:
				outcome.grantId && outcome.active
					? await countGrantDocuments(tx, outcome.grantId, { locales: config.locales })
					: 0,
			agreementCount: outcome.requirements.filter((entry) => entry.disposition === 'required')
				.length,
			// Only meaningful for a grant whose clock has started; the
			// acceptance-required body does not render it.
			expiresAt: new Date(Date.now() + input.termDays * 86_400_000).toISOString().slice(0, 10),
			reason: input.reason ?? ''
		}
	});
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
 * decision. Not a decision, so no sign-in link: there is nothing new to open.
 * The answer comes back by email to a person, never into the app.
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
	tx: Db,
	input: { requestId: string; to: string; locale: string; question: string; replyTo: string | null }
): Promise<void> {
	await enqueueEmail(tx, {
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
