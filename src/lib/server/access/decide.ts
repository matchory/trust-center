import { and, eq, isNull, sql } from 'drizzle-orm';
import { recordEvent, type Origin } from '../audit';
import { getConfig } from '../config';
import {
	accessRequest,
	accessRequestDocument,
	accessRequestQuestion,
	outboundEmail,
	requester,
	type ChannelKind
} from '../db/schema';
import { issueMagicLink, magicLinkUrl } from '../identity/magic-link';
import { unlessPurged } from '../identity/requester';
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
import { announceStartedGrant } from './expiry';
import { createGrant, grantDefaultDaysSetting } from './grants';
import { countItems, resolveGrant, stillOwed } from './resolve';
import { allInScope, honouredTiers, requestTiers } from './scope';
import type { AccessRequestStatus, ScopeTier } from '../../access-types';
import type { Db } from '../db';

export type Decision = 'approve' | 'deny' | 'request_info';

export class DecisionRejected extends Error {}

export class AgreementInScope extends DecisionRejected {}

export class QuestionNotCurrent extends Error {}

export interface DecideRequestInput {
	requestId: string;
	staff: { id: string; email?: string | null };
	decision: Decision;
	documentIds: readonly string[];
	tiers: readonly string[];
	groupIds: readonly string[];
	/** Null takes the deployment's default. */
	termDays: number | null;
	reason: string | null;
	question?: string;
	/** Only the waivers are read: what the scope requires is recomputed. */
	requirements: readonly RequirementChoice[];
	questionAskedAt?: Date | null;
	origin: Origin;
	/** The chat service whose message carried the decision. */
	via?: ChannelKind;
	/** Refuses an approval that needs an agreement, instead of requiring it. */
	refuseAgreements?: boolean;
}

interface DecidedRequest {
	status: Extract<AccessRequestStatus, 'approved' | 'denied' | 'info_requested'>;
	grantId: string | null;
	requirements: RequirementChoice[];
}

export interface DecisionOutcome extends DecidedRequest {
	active: boolean;
	/** Earlier approvals this decision started, each announced in a mail of its own. */
	alsoStarted: string[];
}

/** Null for a request that does not exist or was never verified. */
export async function decideRequest(
	db: Db,
	input: DecideRequestInput
): Promise<DecisionOutcome | null> {
	const [asked] = await db
		.select({ requesterId: accessRequest.requesterId })
		.from(accessRequest)
		.where(eq(accessRequest.id, input.requestId))
		.limit(1);
	if (!asked?.requesterId) return null;
	const { requesterId } = asked;

	const config = getConfig();
	const documentIds = [...new Set(input.documentIds)];
	const tiers = honouredTiers(input.tiers);
	const groupIds = [...new Set(input.groupIds)];

	// The person's row before the request's, as an erasure takes them, or the two can deadlock.
	const outcome = await unlessPurged(db, requesterId, async (tx): Promise<DecisionOutcome> => {
		const [request] = await tx
			.select({
				id: accessRequest.id,
				status: accessRequest.status,
				email: requester.email,
				locale: requester.locale,
				companyDomain: requester.companyDomain
			})
			.from(accessRequest)
			.innerJoin(requester, eq(requester.id, accessRequest.requesterId))
			.where(eq(accessRequest.id, input.requestId))
			.for('update', { of: accessRequest });

		if (!request || request.status === 'approved' || request.status === 'denied') {
			throw new DecisionRejected('request is already decided');
		}

		const [dueDays, acceptanceScope, defaultTemplateId, defaultTermDays] = await readSettings(tx, [
			acceptanceDueDaysSetting,
			acceptanceScopeSetting,
			defaultTemplateSetting,
			grantDefaultDaysSetting
		]);
		const termDays = input.termDays ?? defaultTermDays;

		let decided: DecidedRequest;
		if (input.decision === 'request_info') {
			decided = await askQuestion(
				tx,
				request.id,
				input.question ?? '',
				input.questionAskedAt ?? null
			);
		} else {
			await withdrawPendingQuestions(tx, request.id);
			decided =
				input.decision === 'deny'
					? await deny(tx, request.id, input)
					: await approve(tx, {
							requestId: request.id,
							requesterId,
							staffId: input.staff.id,
							scope: { documentIds, tiers, groupIds },
							choices: input.requirements,
							termDays,
							dueDays,
							defaultTemplateId,
							refuseAgreements: input.refuseAgreements ?? false
						});
		}

		await recordEvent(tx, {
			action: `access_request.${decided.status}`,
			actor: { type: 'staff', id: input.staff.id },
			subjectType: 'access_request',
			subjectId: request.id,
			...input.origin,
			meta: {
				domain: request.companyDomain,
				grantId: decided.grantId,
				tiers,
				groupIds,
				termDays,
				documentCount: documentIds.length,
				requirements: decided.requirements.map(
					(entry) => `${entry.templateId}:${entry.disposition}`
				),
				...(input.via && { via: input.via })
			}
		});

		if (decided.status === 'info_requested') {
			await queueQuestion(tx, {
				requestId: request.id,
				to: request.email,
				locale: request.locale,
				// Never as `reason`: that outlives a requester purge, and egress ships it.
				question: input.question ?? '',
				replyTo: questionReplyTo(input.staff.email, config.mail.staffNotificationEmail)
			});
			return { ...decided, active: false, alsoStarted: [] };
		}

		const { grantId } = decided;
		// After the event above, which is why the term starts. A requester who already holds a valid
		// acceptance starts at once.
		const { activated } = grantId
			? await activateGrants(tx, requesterId, { scope: acceptanceScope, locales: config.locales })
			: { activated: [] };
		const active =
			grantId !== null &&
			(activated.includes(grantId) ||
				decided.requirements.every((entry) => entry.disposition !== 'required'));

		await notifyRequester(
			tx,
			{ requesterId, email: request.email, locale: request.locale },
			{ ...decided, active },
			{ termDays, reason: input.reason }
		);

		const alsoStarted = activated.filter((id) => id !== grantId);
		for (const id of alsoStarted) {
			await announceStartedGrant(tx, id, {
				baseUrl: config.baseUrl,
				linkTtlMinutes: config.magicLinkTtlMinutes,
				locales: config.locales
			});
		}

		return { ...decided, active, alsoStarted };
	});

	if (!outcome) throw new DecisionRejected('the requester was erased');
	return outcome;
}

async function requestedScope(db: Db, requestId: string) {
	const [tiers, documents] = await Promise.all([
		requestTiers(db, requestId),
		db
			.select({ id: accessRequestDocument.documentId })
			.from(accessRequestDocument)
			.where(eq(accessRequestDocument.requestId, requestId))
	]);
	return { tiers, documentIds: documents.map(({ id }) => id), groupIds: [] };
}

/** Everything that was asked for and nothing else, for the default term and without an agreement. */
export async function decideAsRequested(
	db: Db,
	input: {
		requestId: string;
		staff: DecideRequestInput['staff'];
		decision: Extract<Decision, 'approve' | 'deny'>;
		via: ChannelKind;
	}
): Promise<DecisionOutcome | null> {
	return decideRequest(db, {
		...input,
		...(await requestedScope(db, input.requestId)),
		termDays: null,
		reason: null,
		requirements: [],
		refuseAgreements: true,
		origin: {}
	});
}

/** The tier counts by itself: while it holds no document, nothing in it requires an agreement yet. */
const needsAgreement = (tiers: readonly string[], requirements: readonly unknown[]) =>
	tiers.includes('nda') || requirements.length > 0;

/** Whether `decideAsRequested` would approve it now. */
export async function approvableAsRequested(db: Db, requestId: string): Promise<boolean> {
	const scope = await requestedScope(db, requestId);
	if (scope.documentIds.length === 0 && scope.tiers.length === 0) return false;
	if (!(await allInScope(db, scope.documentIds))) return false;
	try {
		const defaultTemplateId = await defaultTemplateSetting.get(db);
		return !needsAgreement(
			scope.tiers,
			await proposeRequirements(db, scope, { defaultTemplateId })
		);
	} catch (cause) {
		if (cause instanceof DefaultTemplateMissing) return false;
		throw cause;
	}
}

/**
 * Matches the `questionAskedAt` the form was rendered with: a double submit mails nobody.
 * Truncated to milliseconds, which is all a JavaScript Date and the form carry.
 */
async function askQuestion(
	tx: Db,
	requestId: string,
	question: string,
	questionAskedAt: Date | null
): Promise<DecidedRequest> {
	const asked = await tx
		.update(accessRequest)
		.set({ status: 'info_requested', questionAskedAt: sql`date_trunc('milliseconds', now())` })
		.where(
			and(
				eq(accessRequest.id, requestId),
				questionAskedAt
					? eq(accessRequest.questionAskedAt, questionAskedAt)
					: isNull(accessRequest.questionAskedAt)
			)
		)
		.returning({ id: accessRequest.id });

	if (asked.length === 0) throw new QuestionNotCurrent();

	await tx.insert(accessRequestQuestion).values({ requestId, text: question });

	return { status: 'info_requested', grantId: null, requirements: [] };
}

async function deny(
	tx: Db,
	requestId: string,
	input: Pick<DecideRequestInput, 'reason' | 'staff'>
): Promise<DecidedRequest> {
	await tx
		.update(accessRequest)
		.set({
			status: 'denied',
			reason: input.reason,
			decidedByStaffId: input.staff.id,
			decidedAt: new Date()
		})
		.where(eq(accessRequest.id, requestId));

	return { status: 'denied', grantId: null, requirements: [] };
}

async function approve(
	tx: Db,
	input: {
		requestId: string;
		requesterId: string;
		staffId: string;
		scope: { documentIds: string[]; tiers: ScopeTier[]; groupIds: string[] };
		choices: readonly RequirementChoice[];
		termDays: number;
		dueDays: number;
		defaultTemplateId: string | null;
		refuseAgreements: boolean;
	}
): Promise<DecidedRequest> {
	const { documentIds, tiers, groupIds } = input.scope;

	if (documentIds.length === 0 && tiers.length === 0 && groupIds.length === 0) {
		throw new DecisionRejected('empty scope: an approval must grant something');
	}

	if (!(await allInScope(tx, documentIds))) {
		throw new DecisionRejected('not requestable: one or more documents are out of scope');
	}

	const requirements = await confirmedRequirements(
		tx,
		input.scope,
		input.choices,
		input.defaultTemplateId
	);
	if (input.refuseAgreements && needsAgreement(tiers, requirements)) {
		throw new AgreementInScope('the scope needs an agreement');
	}
	const inert = requirements.some((entry) => entry.disposition === 'required');

	const { grantId } = await createGrant(tx, {
		requesterId: input.requesterId,
		requestId: input.requestId,
		documentIds,
		tiers,
		groupIds,
		termDays: input.termDays,
		// NULL means waiting on an acceptance, which is when the clock starts.
		expiresAt: inert ? null : new Date(Date.now() + input.termDays * 86_400_000),
		acceptanceDueAt: inert ? new Date(Date.now() + input.dueDays * 86_400_000) : null
	});

	await recordRequirements(tx, grantId, requirements, input.staffId, {
		locales: getConfig().locales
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

	return { status: 'approved', grantId, requirements };
}

/** Recomputed rather than read from the form, so a stale form cannot leave an agreement out. */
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

async function notifyRequester(
	tx: Db,
	to: { requesterId: string; email: string; locale: string },
	decided: DecidedRequest & { active: boolean },
	input: { termDays: number; reason: string | null }
): Promise<void> {
	const config = getConfig();
	const { grantId, active } = decided;

	// Asked of the grant, not the form: tiers and groups grant documents too, and the requester may
	// have accepted an agreement earlier.
	const grant = grantId ? await resolveGrant(tx, grantId, { locales: config.locales }) : undefined;
	const { documentCount, answerCount } = countItems(grant).open;
	const agreementCount = grant && !active ? stillOwed(grant).length : 0;

	const { token } = await issueMagicLink(tx, {
		purpose: 'sign_in',
		requesterId: to.requesterId,
		ttlMinutes: config.magicLinkTtlMinutes
	});

	await enqueueEmail(tx, {
		to: to.email,
		template:
			decided.status === 'denied'
				? 'request_denied'
				: documentCount + answerCount > 0
					? 'request_approved'
					: agreementCount > 0
						? 'request_acceptance_required'
						: 'request_approved_unavailable',
		locale: to.locale,
		payload: {
			url: magicLinkUrl(config.baseUrl, to.locale, { token, purpose: 'sign_in' }),
			documentCount,
			answerCount,
			agreementCount,
			expiresAt: active
				? new Date(Date.now() + input.termDays * 86_400_000).toISOString().slice(0, 10)
				: '',
			reason: input.reason ?? ''
		}
	});
}

/** Without `SMTP_URL` a question stays queued, and would be sent long after the decision. */
async function withdrawPendingQuestions(tx: Db, requestId: string): Promise<void> {
	await tx
		.update(outboundEmail)
		.set({ status: 'failed', payload: {}, lastError: null })
		.where(
			and(
				eq(outboundEmail.template, 'request_question'),
				eq(outboundEmail.status, 'pending'),
				sql`${outboundEmail.payload}->>'requestId' = ${requestId}`
			)
		);
}

/** `null` tells the template not to ask for a reply, which could reach nobody. */
export function questionReplyTo(
	staffEmail: string | null | undefined,
	staffNotificationEmail: string | null | undefined
): string | null {
	return replyToAddress(staffEmail) ?? (staffNotificationEmail?.trim() || null);
}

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
