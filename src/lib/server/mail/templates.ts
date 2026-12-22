import { m } from '../../paraglide/messages.js';
import { assertIsLocale } from '../../paraglide/runtime.js';
import { formatDay } from '../../format';
import { localizePath } from '../../i18n/locale';
import { linkLifetime } from '../../portal/lifetime';
import type { MailAttachment } from './index';

export const MAIL_TEMPLATES = [
	'verify_request',
	'request_approved',
	// Split from `request_approved` rather than a clause inside it: under this
	// phase an approval sometimes means one step remains, and the two land the
	// reader in different places — the documents, or the agreement.
	'request_acceptance_required',
	// Approved with nothing to open and nothing to accept: every document it
	// covers is withdrawn or not published yet. Neither of the two above is
	// true then, and the reader has no step to take.
	'request_approved_unavailable',
	'request_denied',
	// "Send a question" on the decision rail. Not a decision: the request stays
	// open, and the answer goes to a person by email rather than into the app.
	'request_question',
	'sign_in',
	// Split from `sign_in` for the reason `request_acceptance_required` was
	// split from `request_approved`, only sharper: this is the one mail that
	// arrives from an organisation the reader never contacted, so a bare link
	// with no sender, no scope and no term is indistinguishable from phishing.
	'invite',
	// The term of an invited person's grant began with nobody signing anything:
	// its documents stopped asking for an agreement, or came back. Not `invite`,
	// which speaks of an agreement still to come, nor `request_approved`: there
	// was no request.
	'access_started',
	'grant_expiring',
	// The nudge for an approval still waiting on a signature. Distinct from
	// `grant_expiring`: one says access is ending, the other says it never
	// started.
	'acceptance_expiring',
	'staff_new_request',
	// Carries the acceptance record as an attachment. The mail is a convenience:
	// the record itself is the stored object and the portal view, so a
	// deployment with no SMTP at all still produces the evidence.
	'nda_record',
	'subscription_confirm',
	'subscription_notice',
	'subscription_already'
] as const;
export type MailTemplate = (typeof MAIL_TEMPLATES)[number];

export interface RenderedMail {
	subject: string;
	text: string;
}

/** One line of a subscription notice, carried structured so the wording around
 * it is chosen at send time rather than baked in when the mail was queued. */
export interface MailNoticeItem {
	title: string;
	url: string;
	isFallback: boolean;
	/**
	 * The language the title fell back to, so the mail can name it. Optional:
	 * rows queued before it existed still render, with the unnamed label.
	 */
	fallbackLocale?: string;
}

export type MailPayload = Record<
	string,
	string | number | readonly MailAttachment[] | readonly MailNoticeItem[]
>;

/**
 * What every mail knows about the deployment that sends it, resolved by the
 * drain at send time rather than stored in each row: a rename of the
 * organisation reaches mail not yet sent, and rows queued before a field
 * existed still render with it.
 */
export interface MailContext {
	/** The branding's organisation name, which names the sender in every subject. */
	organization: string;
	/** `BASE_URL`, for the signature and the links a reminder carries. */
	baseUrl: string;
	/**
	 * `MAGIC_LINK_TTL_MINUTES`, for a row that does not carry the lifetime its
	 * link was issued with. A row's own `linkTtlMinutes` wins.
	 */
	linkTtlMinutes: number;
	/**
	 * Whether a gated document is published now, so a reminder may point the
	 * reader at the request form: with nothing to request, "ask again" leads
	 * to a page that says so.
	 */
	canRequest: boolean;
}

/**
 * The templates whose reader is not staff. Each names the organisation in its
 * subject and closes with a signature, because a procurement person with
 * requests open at several suppliers cannot otherwise tell which one wrote, and
 * a mail from an unnamed sender reads as phishing. `invite` names it already;
 * `staff_new_request` goes to the operator's own people.
 */
const EXTERNAL: ReadonlySet<MailTemplate> = new Set(
	MAIL_TEMPLATES.filter((id) => id !== 'staff_new_request')
);

/**
 * A date in the mail's own language. Payloads carry an ISO day (`2027-01-08`),
 * which is what a queued row should hold: it stays correct whichever locale
 * renders it, and a wording or format change reaches mail not yet sent. A
 * value that does not parse renders as it came rather than as "Invalid Date".
 */
function mailDay(value: unknown, locale: string): string {
	const text = String(value ?? '');
	const date = new Date(text);

	return text && !Number.isNaN(date.getTime()) ? formatDay(date, locale) : text;
}

/**
 * Every message function is called with an explicit `locale` option, so these
 * render outside the request's AsyncLocalStorage — which matters, because the
 * drain job runs on a timer with no request in scope. A mail rendered in the
 * ambient locale would be whatever the last HTTP request happened to be.
 */
export function renderTemplate(
	id: MailTemplate,
	locale: string,
	payload: MailPayload,
	context: MailContext
): RenderedMail {
	const rendered = renderBody(id, locale, payload, context);
	if (!EXTERNAL.has(id)) return rendered;

	const portalUrl = `${context.baseUrl}${localizePath('/', locale)}`;
	return {
		// The invitation's subject already leads with the organisation.
		subject: id === 'invite' ? rendered.subject : `${context.organization}: ${rendered.subject}`,
		// "-- " is the signature delimiter mail clients recognise and fold away.
		text: `${rendered.text}\n\n-- \n${context.organization}\n${portalUrl}`
	};
}

function renderBody(
	id: MailTemplate,
	locale: string,
	payload: MailPayload,
	context: MailContext
): RenderedMail {
	// Narrowed rather than cast: `locale` arrives from an outbound_email row, and
	// a row naming a locale this build has no catalog for is a real problem. The
	// throw is caught by the drain loop, which retries and then marks the mail
	// failed with the reason recorded — better than silently sending the base
	// locale to someone who asked for another.
	const options = { locale: assertIsLocale(locale) };
	const url = String(payload.url ?? '');
	// Numbers, not strings: the messages choose their plural form from them.
	const documentCount = Number(payload.documentCount ?? 0);
	const agreementCount = Number(payload.agreementCount ?? 0);
	const expiresAt = mailDay(payload.expiresAt, options.locale);
	const agreement = String(payload.agreement ?? '');
	const dueAt = mailDay(payload.dueAt, options.locale);
	// Named fields of their own rather than reused ones: `agreement` already
	// means "the title of an agreement" and `expiresAt` "when access ends", and
	// an invitation needs neither. A value smuggled through either would render
	// correctly in the one template that reads it and wrongly in the other.
	const organization = String(payload.organization ?? context.organization);
	// The lifetime the link was issued with, carried by the row where the caller
	// knew it, so the mail states it exactly rather than "expires shortly".
	// In the words the page that promised the link uses (`linkLifetime`).
	const lifetime = linkLifetime(
		Number(payload.linkTtlMinutes ?? context.linkTtlMinutes),
		options.locale
	);
	// The reminders carry no link of their own: what they point at is a public
	// page, the same for every reader, so it is built here in the row's locale.
	const portalPath = (path: string) => `${context.baseUrl}${localizePath(path, locale)}`;

	switch (id) {
		case 'verify_request':
			return {
				subject: m.mail_verify_request_subject({}, options),
				text: m.mail_verify_request_body({ url, lifetime }, options)
			};
		case 'request_approved':
			return {
				subject: m.mail_request_approved_subject({}, options),
				text: m.mail_request_approved_body({ url, documentCount, expiresAt, lifetime }, options)
			};
		case 'request_acceptance_required':
			return {
				subject: m.mail_request_acceptance_required_subject({}, options),
				text: m.mail_request_acceptance_required_body({ url, agreementCount, lifetime }, options)
			};
		case 'request_approved_unavailable':
			// Two bodies, by whether the term has begun: one that has not has no
			// end to name, and is told what begins it.
			return {
				subject: m.mail_request_approved_unavailable_subject({}, options),
				text: expiresAt
					? m.mail_request_approved_unavailable_body_running({ url, expiresAt, lifetime }, options)
					: m.mail_request_approved_unavailable_body({ url, lifetime }, options)
			};
		case 'request_denied': {
			// Two bodies, as `request_question` has: a decision saved without a
			// reason would otherwise end the mail in an empty paragraph.
			const reason = String(payload.reason ?? '').trim();
			return {
				subject: m.mail_request_denied_subject({}, options),
				text: reason
					? m.mail_request_denied_body({ reason }, options)
					: m.mail_request_denied_body_no_reason({}, options)
			};
		}
		case 'request_question':
			// Two bodies rather than one with a clause: without a reply address a
			// reply goes to the sending address, which may be one nobody reads, so
			// the mail must not ask for one. `replyTo` is the same value the drain
			// puts in the header, so the sentence and the header agree.
			return {
				subject: m.mail_request_question_subject({}, options),
				text: payload.replyTo
					? m.mail_request_question_body({ question: String(payload.question ?? '') }, options)
					: m.mail_request_question_body_no_reply(
							{ question: String(payload.question ?? '') },
							options
						)
			};
		case 'sign_in':
			return {
				subject: m.mail_sign_in_subject({}, options),
				text: m.mail_sign_in_body({ url, lifetime }, options)
			};
		case 'invite':
			// No staff name anywhere in it. The invitee has a relationship with the
			// organisation, not with whoever typed their address, and no template
			// in this list exposes staff identity to a requester.
			return {
				subject: m.mail_invite_subject({ organization }, options),
				// With nothing published in its scope yet, "0 documents" to open would
				// be the first thing this reader ever hears from the organisation.
				text:
					documentCount > 0
						? m.mail_invite_body({ organization, documentCount, url, lifetime }, options)
						: m.mail_invite_body_unavailable({ organization, url, lifetime }, options)
			};
		case 'access_started':
			return {
				subject: m.mail_access_started_subject({}, options),
				text: m.mail_access_started_body(
					{
						organization,
						documentCount,
						expiresAt,
						url,
						lifetime,
						signInUrl: portalPath('/request?resume=1')
					},
					options
				)
			};
		case 'grant_expiring':
			return {
				subject: m.mail_grant_expiring_subject({}, options),
				text: context.canRequest
					? m.mail_grant_expiring_body(
							{ documentCount, expiresAt, url: portalPath('/request') },
							options
						)
					: m.mail_grant_expiring_body_no_request({ documentCount, expiresAt }, options)
			};
		case 'acceptance_expiring':
			return {
				subject: m.mail_acceptance_expiring_subject({}, options),
				text: m.mail_acceptance_expiring_body(
					// The sign-in form, not the request form: this reader has an
					// approval already and only needs a link to reach the agreement.
					{ dueAt, url: portalPath('/request?resume=1') },
					options
				)
			};
		case 'staff_new_request':
			return {
				subject: m.mail_staff_new_request_subject({}, options),
				text: m.mail_staff_new_request_body({ url }, options)
			};
		case 'nda_record':
			return {
				subject: m.mail_nda_record_subject({ agreement }, options),
				text: m.mail_nda_record_body({ agreement }, options)
			};
		case 'subscription_confirm':
			return {
				subject: m.mail_subscription_confirm_subject({}, options),
				text: m.mail_subscription_confirm_body({ url, lifetime }, options)
			};
		case 'subscription_notice': {
			// Composed here rather than by the notify job, so the payload column
			// keeps the promise its comment makes: a correction to the fallback
			// wording or the item layout reaches mail that has not gone out yet,
			// and the text is produced in the row's locale rather than in the one
			// the tick happened to plan under.
			const items = (payload.items ?? []) as readonly MailNoticeItem[];
			const lines = items.map((item) => {
				// Named in the reader's language ("nur auf Englisch verfügbar"), as the
				// portal's own fallback notice does.
				const language = item.fallbackLocale
					? new Intl.DisplayNames([options.locale], { type: 'language' }).of(item.fallbackLocale)
					: undefined;
				const label = !item.isFallback
					? ''
					: language
						? ` (${m.mail_subscription_notice_fallback_named({ language }, options)})`
						: ` (${m.mail_subscription_notice_fallback({}, options)})`;
				return `${item.title}${label}\n${item.url}`;
			});
			return {
				subject: m.mail_subscription_notice_subject({}, options),
				text: m.mail_subscription_notice_body(
					{ url, items: lines.join('\n\n'), count: String(items.length) },
					options
				)
			};
		}
		case 'subscription_already':
			return {
				subject: m.mail_subscription_already_subject({}, options),
				text: m.mail_subscription_already_body({ url }, options)
			};
	}
}
