import { error, fail, redirect } from '@sveltejs/kit';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import {
	decideRequest,
	DecisionRejected,
	getRequestForAdmin,
	QuestionNotCurrent,
	queueQuestion,
	questionReplyTo,
	requestableDocuments,
	type Decision
} from '#lib/server/access/requests.ts';
import { requestArrival } from '#lib/server/access/attribution.ts';
import { announceStartedGrant } from '#lib/server/access/expiry.ts';
import { countGrantDocuments, defaultGrantDays } from '#lib/server/access/grants.ts';
import { listGroups } from '#lib/server/access/groups.ts';
import { PHASE_TIERS } from '#lib/server/access/scope.ts';
import { queryEvents, recordEvent } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	DefaultTemplateMissing,
	proposeRequirements,
	RequirementNotRenderable,
	type RequirementChoice
} from '#lib/server/nda/requirements.ts';
import { outstandingAgreements } from '#lib/server/nda/acceptance.ts';
import { acceptanceDueDays, acceptanceScope, defaultTemplateId } from '#lib/server/nda/settings.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { issueMagicLink } from '#lib/server/identity/magic-link.ts';
import { enqueueEmail } from '#lib/server/mail/queue.ts';
import type { Db } from '#lib/server/db/index.ts';
import type { AcceptanceScope } from '#lib/nda-types.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const config = getConfig();

	const [request, documents, groups, defaultTermDays, templates, defaultTemplate] =
		await Promise.all([
			getRequestForAdmin(db, params.id),
			requestableDocuments(db, locals.locale),
			listGroups(db),
			defaultGrantDays(db, config.accessGrantDefaultDays),
			listTemplates(db, config.locales),
			defaultTemplateId(db)
		]);

	if (!request) error(404, 'Not found');

	const [historyRows, arrival] = await Promise.all([
		queryEvents(db, { actorId: request.requesterId, limit: 5 }),
		requestArrival(db, request.id)
	]);

	const history = await auditHistory(db, historyRows);

	let proposed: string[] = [];
	let noDefaultAgreement = false;

	try {
		proposed = await proposeRequirements(
			db,
			{ documentIds: request.requestedDocumentIds, tiers: request.tiers, groupIds: [] },
			{ defaultTemplateId: defaultTemplate }
		);
	} catch (cause) {
		if (!(cause instanceof DefaultTemplateMissing)) throw cause;
		noDefaultAgreement = true;
	}

	return {
		request,
		breadcrumb: request.email,
		history,
		arrival,
		documents,
		groups,
		tiers: [...PHASE_TIERS],
		defaultTermDays,
		templates,
		proposed,
		noDefaultAgreement,
		questionReplyTo: questionReplyTo(locals.staff?.email, config.mail.staffNotificationEmail)
	};
};

async function queueDecisionMail(
	tx: Db,
	request: { requesterId: string; email: string; requesterLocale: string },
	decided: Awaited<ReturnType<typeof decideRequest>>,
	options: {
		baseUrl: string;
		linkTtlMinutes: number;
		locales: readonly string[];
		scope: AcceptanceScope;
		termDays: number;
		reason: string | null;
	}
): Promise<void> {
	const { grantId, active } = decided;
	// Asked of the grant, not the form: tiers and groups grant documents too, and the requester may
	// have accepted an agreement earlier.
	const documentCount = grantId && active ? await countGrantDocuments(tx, grantId, options) : 0;
	const agreementCount =
		grantId && !active
			? (
					await outstandingAgreements(tx, request.requesterId, {
						locales: options.locales,
						locale: request.requesterLocale,
						scope: options.scope,
						grantId
					})
				).length
			: 0;

	const { token } = await issueMagicLink(tx, {
		purpose: 'sign_in',
		requesterId: request.requesterId,
		ttlMinutes: options.linkTtlMinutes
	});

	await enqueueEmail(tx, {
		to: request.email,
		template:
			decided.status === 'denied'
				? 'request_denied'
				: documentCount > 0
					? 'request_approved'
					: agreementCount > 0
						? 'request_acceptance_required'
						: 'request_approved_unavailable',
		locale: request.requesterLocale,
		payload: {
			url: `${options.baseUrl}${localizePath(
				`/access/verify?token=${encodeURIComponent(token)}`,
				request.requesterLocale
			)}`,
			documentCount,
			agreementCount,
			expiresAt: active
				? new Date(Date.now() + options.termDays * 86_400_000).toISOString().slice(0, 10)
				: '',
			reason: options.reason ?? ''
		}
	});
}

type DecisionFailure = AdminActionFailure & { question: string };

async function decide(event: Parameters<Actions[string]>[0], decision: Decision) {
	const db = getDb();
	const config = getConfig();
	const staff = event.locals.staff;
	if (!staff) error(403, 'Forbidden');

	const request = await getRequestForAdmin(db, event.params.id);
	if (!request) error(404, 'Not found');

	const form = await readForm(event.request);
	const reason = String(form.get('reason') ?? '').trim() || null;
	const question = String(form.get('question') ?? '').trim();
	const refuse = (status: number, failure: AdminActionFailure) =>
		fail<DecisionFailure>(status, { ...failure, question });

	if (decision === 'request_info' && !question) {
		return refuse(400, { field: 'question' });
	}

	if (question.length > 2000) {
		return refuse(400, { field: 'question', message: 'too-long' });
	}

	const askedRaw = String(form.get('questionAskedAt') ?? '');
	const questionAskedAt = askedRaw ? new Date(askedRaw) : null;
	if (questionAskedAt && Number.isNaN(questionAskedAt.getTime())) {
		return refuse(400, { field: 'decision' });
	}

	const termRaw = String(form.get('termDays') ?? '').trim();
	const termDays = termRaw
		? Number(termRaw)
		: await defaultGrantDays(db, config.accessGrantDefaultDays);

	if (!Number.isInteger(termDays) || termDays < 1 || termDays > 3650) {
		return refuse(400, { field: 'termDays' });
	}

	const documentIds = form.getAll('documentIds').map(String).filter(Boolean);
	const tiers = form.getAll('tiers').map(String).filter(Boolean);
	const groupIds = form.getAll('groupIds').map(String).filter(Boolean);

	// `decideRequest` recomputes what the scope requires, so a stale form cannot leave an agreement out.
	const waived = new Set(form.getAll('waived').map(String));
	const requirements: RequirementChoice[] = [
		...new Set(form.getAll('requirements').map(String).filter(Boolean))
	].map((templateId) => ({
		templateId,
		disposition: waived.has(templateId) ? 'waived' : 'required',
		reason: String(form.get(`reason.${templateId}`) ?? '').trim() || null
	}));

	const dueDays = await acceptanceDueDays(db, config.ndaAcceptanceDueDays);
	const scope = await acceptanceScope(db);

	let outcome;
	try {
		// With its mail: a retry of a decision whose mail failed would be refused as already decided.
		outcome = await db.transaction(async (tx) => {
			const decided = await decideRequest(tx, {
				requestId: request.id,
				staffUserId: staff.id,
				decision,
				documentIds,
				tiers,
				groupIds,
				termDays,
				// Never the question: `access_request.reason` outlives a requester purge, and egress ships it.
				reason,
				requirements,
				acceptanceDueDays: dueDays,
				locales: config.locales,
				acceptanceScope: scope,
				questionAskedAt,
				record: async (tx, decided) => {
					await recordEvent(tx, {
						action: `access_request.${decided.status}`,
						actor: { type: 'staff', id: staff.id },
						subjectType: 'access_request',
						subjectId: request.id,
						ip: clientIp(event) ?? undefined,
						ua: event.request.headers.get('user-agent') ?? undefined,
						meta: {
							domain: request.companyDomain,
							grantId: decided.grantId,
							tiers,
							groupIds,
							termDays,
							documentCount: documentIds.length,
							requirements: decided.requirements.map(
								(entry) => `${entry.templateId}:${entry.disposition}`
							)
						}
					});
				}
			});

			if (decided.status === 'info_requested') {
				await queueQuestion(tx, {
					requestId: request.id,
					to: request.email,
					locale: request.requesterLocale,
					question,
					replyTo: questionReplyTo(staff.email, config.mail.staffNotificationEmail)
				});
				return decided;
			}

			const mailOptions = {
				baseUrl: config.baseUrl,
				linkTtlMinutes: config.magicLinkTtlMinutes,
				locales: config.locales
			};
			await queueDecisionMail(tx, request, decided, { ...mailOptions, scope, termDays, reason });
			for (const grantId of decided.alsoStarted) {
				await announceStartedGrant(tx, grantId, mailOptions);
			}

			return decided;
		});
	} catch (cause) {
		if (cause instanceof QuestionNotCurrent) {
			return refuse(409, { field: 'decision', message: 'question-not-current' });
		}
		if (cause instanceof DecisionRejected) return refuse(409, { field: 'decision' });
		if (cause instanceof RequirementNotRenderable) {
			return refuse(409, { field: 'decision', message: 'unrenderable' });
		}
		throw cause;
	}

	if (outcome.status === 'info_requested') {
		redirect(303, localizePath(`/admin/requests/${request.id}`, event.locals.locale));
	}
}

export const actions: Actions = {
	approve: (event) => decide(event, 'approve'),
	deny: (event) => decide(event, 'deny'),
	requestInfo: (event) => decide(event, 'request_info')
};
