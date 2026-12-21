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
import { requestArrival } from '#lib/server/access/attribution.ts';
import { grantDefaultDaysSetting } from '#lib/server/access/grants.ts';
import { listGroups } from '#lib/server/access/groups.ts';
import { PHASE_TIERS } from '#lib/server/access/scope.ts';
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
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const config = getConfig();

	// Independent reads. Awaited in sequence they were one round trip each
	// before this page rendered, and nothing here needs anything else here.
	const [request, documents, groups, [defaultTermDays, defaultTemplate], templates] =
		await Promise.all([
			getRequestForAdmin(db, params.id),
			// The full list, not just what was asked for: §9.4 lets an approver
			// narrow *or* widen.
			requestableDocuments(db, locals.locale),
			listGroups(db),
			readSettings(db, [grantDefaultDaysSetting, defaultTemplateSetting]),
			// For the names, so the requirement list reads as agreements rather
			// than as uuids.
			listTemplates(db, config.locales)
		]);

	if (!request) error(404, 'Not found');

	// §9.2's "This requester before". Keyed on the actor rather than on the
	// request, which is both what the panel is about and why a purged
	// requester's history correctly comes back empty: pseudonymised events no
	// longer carry an actor id. `auditHistory` projects the rows, so this
	// requester's `ip` and `ua` never reach the browser.
	const [historyRows, arrival] = await Promise.all([
		queryEvents(db, { actorId: request.requesterId, limit: 5 }),
		// A3's header sentence. Its two facts — when the address was verified and
		// which rule sent the request to review — are both in the event
		// verification wrote and in no column.
		requestArrival(db, request.id)
	]);

	const history = await auditHistory(db, historyRows);

	// The proposal is computed for the *requested* scope, so the form arrives
	// pre-filled. The approver may then change the scope; what is stored is only
	// ever the set they confirmed (P3.9), and §7.3's live check at delivery is
	// what catches a scope widened past it.
	let proposed: string[] = [];
	let noDefaultAgreement = false;

	try {
		proposed = await proposeRequirements(
			db,
			{ documentIds: request.requestedDocumentIds, tiers: request.tiers, groupIds: [] },
			{ defaultTemplateId: defaultTemplate }
		);
	} catch (cause) {
		// An operator's configuration gap, not a server fault: an nda-tier
		// document is in scope and nobody has said which agreement covers it.
		// The page says so; it does not 500.
		if (!(cause instanceof DefaultTemplateMissing)) throw cause;
		noDefaultAgreement = true;
	}

	return {
		request,
		// The breadcrumb's third segment — the same string the <h1> below shows,
		// so the bar and the heading never disagree (spec §7.3).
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
		// Where the requester's answer to "Send a question" goes, so the rail can
		// say so — resolved by the function the action uses, so the two agree.
		questionReplyTo: questionReplyTo(locals.staff?.email, config.mail.staffNotificationEmail)
	};
};

/**
 * Every refusal carries the question as typed. The form is a native POST, so
 * the page that answers a refusal is rendered from scratch, and a question
 * somebody wrote would otherwise be gone with the tab's state.
 */
type DecisionFailure = AdminActionFailure & { question: string };

async function decide(event: Parameters<Actions[string]>[0], decision: Decision) {
	const staff = event.locals.staff;
	if (!staff) error(403, 'Forbidden');

	const form = await event.request.formData();
	const reason = String(form.get('reason') ?? '').trim() || null;
	// Its own field, read only on its own branch: one form posts every field on
	// every submit, and the reason box beside the scope is what a denial sends.
	// Line breaks as the browser counted them against `maxlength`: it counts one
	// character and submits two, so a full box would otherwise be refused here.
	const question = String(form.get('question') ?? '')
		.replace(/\r\n/g, '\n')
		.trim();
	const refuse = (status: number, failure: AdminActionFailure) =>
		fail<DecisionFailure>(status, { ...failure, question });

	// A question nobody wrote would mail the requester an empty paragraph and
	// park the request in `info_requested` for nothing.
	if (decision === 'request_info' && !question) {
		return refuse(400, { field: 'question' });
	}

	// What a mail body should carry, and the bound the public form's free text
	// has. The textarea enforces it; this is for a client that does not.
	if (question.length > 2000) {
		return refuse(400, { field: 'question', message: 'too-long' });
	}

	// When the page this form came from last saw a question asked; empty when it
	// saw none. Malformed is not "none", which would let it pass as a first ask.
	const askedRaw = String(form.get('questionAskedAt') ?? '');
	const questionAskedAt = askedRaw ? new Date(askedRaw) : null;
	if (questionAskedAt && Number.isNaN(questionAskedAt.getTime())) {
		return refuse(400, { field: 'decision' });
	}

	// A term in days, not an absolute date: a grant's clock starts at
	// acceptance rather than at approval, and a date chosen today would land
	// wherever that happened to fall. Blank takes the deployment's default.
	const termRaw = String(form.get('termDays') ?? '').trim();
	const termDays = termRaw ? Number(termRaw) : null;
	if (termDays !== null && (!Number.isInteger(termDays) || termDays < 1 || termDays > 3650)) {
		return refuse(400, { field: 'termDays' });
	}

	// Two fields rather than one `templateId:disposition` pair per row: an
	// unchecked checkbox posts nothing, so a single field would need a hidden
	// twin per row and a rule for which of the two wins. `requirements` is the
	// set the approver confirmed applies; `waived` is the subset they excused.
	// `decideRequest` reads only the waivers: it recomputes what the decided
	// scope requires itself, so a stale form cannot leave an agreement out.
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
			documentIds: form.getAll('documentIds').map(String).filter(Boolean),
			tiers: form.getAll('tiers').map(String).filter(Boolean),
			groupIds: form.getAll('groupIds').map(String).filter(Boolean),
			termDays,
			reason,
			question,
			requirements,
			questionAskedAt,
			origin: requestOrigin(event)
		});
	} catch (cause) {
		// Nothing was sent. The page renders the request as it now stands, whose
		// last-asked time is the answer to "did my first click go through?".
		if (cause instanceof QuestionNotCurrent) {
			return refuse(409, { field: 'decision', message: 'question-not-current' });
		}
		// A race with another approver, or a scope naming something out of
		// bounds. Both are the operator's to see, unlike a submission rejection.
		if (cause instanceof DecisionRejected) return refuse(409, { field: 'decision' });
		// An agreement nobody could be shown. §5.2: the failure lands here, where
		// a person is present, rather than at the click-through where one is not.
		if (cause instanceof RequirementNotRenderable) {
			return refuse(409, { field: 'decision', message: 'unrenderable' });
		}
		throw cause;
	}

	if (!outcome) error(404, 'Not found');

	if (outcome.status === 'info_requested') {
		// The decision form is a native POST, so without a redirect a reload
		// re-sends it: another mail, another event. The status on the page it
		// lands on is the confirmation.
		redirect(303, localizePath(`/admin/requests/${event.params.id}`, event.locals.locale));
	}
}

export const actions: Actions = {
	approve: (event) => decide(event, 'approve'),
	deny: (event) => decide(event, 'deny'),
	requestInfo: (event) => decide(event, 'request_info')
};
