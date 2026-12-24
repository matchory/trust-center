import { error, fail, redirect } from '@sveltejs/kit';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import {
	decideRequest,
	DecisionRejected,
	QuestionNotCurrent,
	questionReplyTo,
	type Decision
} from '#lib/server/access/decide.ts';
import { getRequestForAdmin } from '#lib/server/access/queue.ts';
import { requestableDocuments } from '#lib/server/access/submit.ts';
import { grantDefaultDaysSetting } from '#lib/server/access/grants.ts';
import { listGroups } from '#lib/server/access/groups.ts';
import { PHASE_TIERS, postedScope, type PostedScope } from '#lib/server/access/scope.ts';
import { requestTimeline } from '#lib/server/access/timeline.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	DefaultTemplateMissing,
	proposeRequirements,
	RequirementNotRenderable,
	type RequirementChoice
} from '#lib/server/nda/requirements.ts';
import { defaultTemplateSetting } from '#lib/server/nda/settings.ts';
import { readSettings } from '#lib/server/settings.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import { requestOrigin } from '#lib/server/http/client-ip.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import { m } from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const config = getConfig();

	const [request, documents, groups, [defaultTermDays, defaultTemplate], templates] =
		await Promise.all([
			getRequestForAdmin(db, params.id),
			requestableDocuments(db, locals.locale),
			listGroups(db),
			readSettings(db, [grantDefaultDaysSetting, defaultTemplateSetting]),
			listTemplates(db, config.locales)
		]);

	if (!request) error(404, 'Not found');

	const [historyRows, timeline] = await Promise.all([
		queryEvents(db, { actorId: request.requesterId, limit: 5 }),
		requestTimeline(db, request.id)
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
		breadcrumb: request.requesterPurged
			? m.admin_request_erased_title()
			: request.name || request.email,
		history,
		timeline,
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

const DECISIONS: readonly Decision[] = ['approve', 'request_info', 'deny'];

type DecisionFailure = AdminActionFailure & {
	question: string;
	decision: Decision | null;
	scope: PostedScope;
	termDays: number | null;
};

export const actions: Actions = {
	decide: async (event) => {
		const staff = event.locals.staff;
		if (!staff) error(403, 'Forbidden');

		const form = await readForm(event.request);
		const decision = DECISIONS.find((option) => option === form.get('decision')) ?? null;
		const reason = String(form.get('reason') ?? '').trim() || null;
		const question = String(form.get('question') ?? '').trim();
		const scope = postedScope(form);
		const termRaw = String(form.get('termDays') ?? '').trim();
		const termDays = termRaw ? Number(termRaw) : null;
		const termValid =
			termDays === null || (Number.isInteger(termDays) && termDays >= 1 && termDays <= 3650);
		const refuse = (status: number, failure: AdminActionFailure) =>
			fail<DecisionFailure>(status, {
				...failure,
				question,
				decision,
				scope,
				termDays: termValid ? termDays : null
			});

		if (!decision) return refuse(400, { field: 'decision', message: 'verdict-required' });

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

		if (!termValid) return refuse(400, { field: 'termDays' });

		// `decideRequest` recomputes what the scope requires, so a stale form cannot leave an agreement out.
		const waived = new Set(form.getAll('waived').map(String));
		const requirements: RequirementChoice[] = [
			...new Set(form.getAll('requirements').map(String).filter(Boolean))
		].map((templateId) => ({
			templateId,
			disposition: waived.has(templateId) ? 'waived' : 'required',
			reason: String(form.get(`reason.${templateId}`) ?? '').trim() || null
		}));

		let outcome;
		try {
			outcome = await decideRequest(getDb(), {
				requestId: event.params.id,
				staff,
				decision,
				...scope,
				termDays,
				reason,
				question,
				requirements,
				questionAskedAt,
				origin: requestOrigin(event)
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

		if (!outcome) error(404, 'Not found');

		if (outcome.status === 'info_requested') {
			redirect(303, localizePath(`/admin/requests/${event.params.id}`, event.locals.locale));
		}
	}
};
