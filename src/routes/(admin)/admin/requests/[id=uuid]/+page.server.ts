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
import { outstandingAgreements } from '#lib/server/nda/acceptance.ts';
import { acceptanceDueDays, acceptanceScope, defaultTemplateId } from '#lib/server/nda/settings.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { issueMagicLink } from '#lib/server/identity/magic-link.ts';
import { enqueueEmail } from '#lib/server/mail/queue.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const config = getConfig();

	// Independent reads. Awaited in sequence they were one round trip each
	// before this page rendered, and nothing here needs anything else here.
	const [request, documents, groups, defaultTermDays, templates, defaultTemplate] =
		await Promise.all([
			getRequestForAdmin(db, params.id),
			// The full list, not just what was asked for: §9.4 lets an approver
			// narrow *or* widen.
			requestableDocuments(db, locals.locale),
			listGroups(db),
			defaultGrantDays(db, config.accessGrantDefaultDays),
			// For the names, so the requirement list reads as agreements rather
			// than as uuids.
			listTemplates(db, config.locales),
			defaultTemplateId(db)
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
 * The mail a decision produces carries a `sign_in` magic link rather than a
 * bare portal URL. By the time a human decides, the requester's session from
 * verification is long gone, and a link to a page that bounces them to the
 * request form is not a notification of approval.
 */
async function notifyRequester(
	requesterId: string,
	email: string,
	locale: string,
	template:
		| 'request_approved'
		| 'request_acceptance_required'
		| 'request_approved_unavailable'
		| 'request_denied',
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
		// The requester's locale, recorded at verification — not the operator's.
		// A German prospect who used the German portal must not get English mail.
		locale,
		payload: { url, ...payload }
	});
}

/**
 * Every refusal carries the question as typed. The form is a native POST, so
 * the page that answers a refusal is rendered from scratch, and a question
 * somebody wrote would otherwise be gone with the tab's state.
 */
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

	// A term in days, not an absolute date. In Phase 3b a grant's clock starts
	// at acceptance rather than at approval, and a date chosen today would land
	// wherever that happened to fall; days is also the unit the default setting
	// is already stored in.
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

	const dueDays = await acceptanceDueDays(db, config.ndaAcceptanceDueDays);
	const scope = await acceptanceScope(db);

	let outcome;
	try {
		// One transaction around the decision, its event and — for a question —
		// its mail. A request marked as asked with no mail queued refuses the
		// operator's retry as "already asked"; an event without its decision is a
		// line in an append-only log about something that never happened.
		outcome = await db.transaction(async (tx) => {
			const decided = await decideRequest(tx, {
				requestId: request.id,
				staffUserId: staff.id,
				decision,
				documentIds,
				tiers,
				groupIds,
				termDays,
				// Not the question. `access_request.reason` outlives a requester purge
				// and egress ships it; the question lives only in its queued mail,
				// whose payload a purge blanks, as the retention sweep does once the
				// mail has been sent.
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
						// No email, name, or company: spec §10 keeps requester personal data out
						// of meta. The domain is the company's, and it is what rules match on.
						meta: {
							domain: request.companyDomain,
							grantId: decided.grantId,
							tiers,
							groupIds,
							termDays,
							documentCount: documentIds.length,
							// Which agreements were required and which excused is the part of a
							// decision an auditor asks about. Template ids are the company's own
							// objects, not the requester's data. What the decision froze, not what
							// the form posted: the two differ for a stale form.
							requirements: decided.requirements.map(
								(entry) => `${entry.templateId}:${entry.disposition}`
							)
						}
					});
				}
			});

			// Not a decision, so no sign-in link: there is nothing new to open. The
			// answer comes back by email to a person, never into the app.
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

	if (outcome.status === 'info_requested') {
		// The decision form is a native POST, so without a redirect a reload
		// re-sends it: another mail, another event. The status on the page it
		// lands on is the confirmation.
		redirect(303, localizePath(`/admin/requests/${request.id}`, event.locals.locale));
	}

	if (outcome.status === 'approved' || outcome.status === 'denied') {
		// The mail says what the requester can do now, so it is asked of the grant
		// as it stands after the decision, as the portal, activation and the jobs
		// read it. What the approver confirmed is no guide: it covers the drafts in
		// scope too, whose agreement the portal does not ask for, and one the
		// requester accepted earlier is a step already done.
		//
		// What the grant covers, too, is asked of the grant: the form's document
		// list is one of three scope sources, so a tier or a group would count none.
		const documentCount =
			outcome.grantId && outcome.active
				? await countGrantDocuments(db, outcome.grantId, { locales: config.locales })
				: 0;
		const agreementCount =
			outcome.grantId && !outcome.active
				? (
						await outstandingAgreements(db, request.requesterId, {
							locales: config.locales,
							locale: request.requesterLocale,
							scope,
							grantId: outcome.grantId
						})
					).length
				: 0;
		const template =
			outcome.status === 'denied'
				? 'request_denied'
				: documentCount > 0
					? 'request_approved'
					: agreementCount > 0
						? 'request_acceptance_required'
						: 'request_approved_unavailable';

		await notifyRequester(request.requesterId, request.email, request.requesterLocale, template, {
			documentCount,
			agreementCount,
			// Empty for a grant whose clock has not started: it has no end to name.
			expiresAt: outcome.active
				? new Date(Date.now() + termDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
				: '',
			reason: reason ?? ''
		});
	}
}

export const actions: Actions = {
	approve: (event) => decide(event, 'approve'),
	deny: (event) => decide(event, 'deny'),
	requestInfo: (event) => decide(event, 'request_info')
};
