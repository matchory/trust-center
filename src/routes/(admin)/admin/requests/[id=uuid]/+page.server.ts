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
import { acceptanceDueDays, acceptanceScope, defaultTemplateId } from '#lib/server/nda/settings.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { issueMagicLink } from '#lib/server/identity/magic-link.ts';
import { enqueueEmail } from '#lib/server/mail/queue.ts';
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

async function notifyRequester(
	requesterId: string,
	email: string,
	locale: string,
	template: 'request_approved' | 'request_acceptance_required' | 'request_denied',
	payload: { documentCount: number; agreementCount: number; expiresAt: string; reason: string }
): Promise<void> {
	const db = getDb();
	const config = getConfig();

	const { token } = await issueMagicLink(db, {
		purpose: 'sign_in',
		requesterId,
		ttlMinutes: config.magicLinkTtlMinutes
	});

	const url = `${config.baseUrl}${localizePath(
		`/access/verify?token=${encodeURIComponent(token)}`,
		locale
	)}`;

	await enqueueEmail(db, {
		to: email,
		template,
		locale,
		payload: { url, ...payload }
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

	const form = await event.request.formData();
	const reason = String(form.get('reason') ?? '').trim() || null;
	// `maxlength` counts a line break as one character, but the browser submits two.
	const question = String(form.get('question') ?? '')
		.replace(/\r\n/g, '\n')
		.trim();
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
		// One transaction: a request marked as asked with no mail queued would refuse the retry as already asked.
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
				questionAskedAt
			});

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

			if (decided.status === 'info_requested') {
				await queueQuestion(tx, {
					requestId: request.id,
					to: request.email,
					locale: request.requesterLocale,
					question,
					replyTo: questionReplyTo(staff.email, config.mail.staffNotificationEmail)
				});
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

	if (outcome.status === 'approved' || outcome.status === 'denied') {
		// Asked of the grant, not the form: an earlier acceptance may already cover the agreement.
		const template =
			outcome.status === 'denied'
				? 'request_denied'
				: outcome.active
					? 'request_approved'
					: 'request_acceptance_required';

		await notifyRequester(request.requesterId, request.email, request.requesterLocale, template, {
			documentCount:
				outcome.grantId && outcome.active
					? await countGrantDocuments(db, outcome.grantId, { locales: config.locales })
					: 0,
			agreementCount: outcome.requirements.filter((entry) => entry.disposition === 'required')
				.length,
			expiresAt: new Date(Date.now() + termDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
			reason: reason ?? ''
		});
	}
}

export const actions: Actions = {
	approve: (event) => decide(event, 'approve'),
	deny: (event) => decide(event, 'deny'),
	requestInfo: (event) => decide(event, 'request_info')
};
