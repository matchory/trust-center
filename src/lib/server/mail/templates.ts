import { m } from '../../paraglide/messages.js';
import { assertIsLocale } from '../../paraglide/runtime.js';
import { formatDay } from '../../format';
import type { MailAttachment } from './index';

export const MAIL_TEMPLATES = [
	'verify_request',
	'request_approved',
	// Split from `request_approved` rather than a clause inside it: under this
	// phase an approval sometimes means one step remains, and the two land the
	// reader in different places — the documents, or the agreement.
	'request_acceptance_required',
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
	payload: MailPayload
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
	const organization = String(payload.organization ?? '');
	const linkTtlMinutes = String(payload.linkTtlMinutes ?? '');

	switch (id) {
		case 'verify_request':
			return {
				subject: m.mail_verify_request_subject({}, options),
				text: m.mail_verify_request_body({ url }, options)
			};
		case 'request_approved':
			return {
				subject: m.mail_request_approved_subject({}, options),
				text: m.mail_request_approved_body({ url, documentCount, expiresAt }, options)
			};
		case 'request_acceptance_required':
			return {
				subject: m.mail_request_acceptance_required_subject({}, options),
				text: m.mail_request_acceptance_required_body({ url, agreementCount }, options)
			};
		case 'request_denied':
			return {
				subject: m.mail_request_denied_subject({}, options),
				text: m.mail_request_denied_body({ reason: String(payload.reason ?? '') }, options)
			};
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
				text: m.mail_sign_in_body({ url }, options)
			};
		case 'invite':
			// No staff name anywhere in it. The invitee has a relationship with the
			// organisation, not with whoever typed their address, and no template
			// in this list exposes staff identity to a requester.
			return {
				subject: m.mail_invite_subject({ organization }, options),
				text: m.mail_invite_body({ organization, documentCount, url, linkTtlMinutes }, options)
			};
		case 'grant_expiring':
			return {
				subject: m.mail_grant_expiring_subject({}, options),
				text: m.mail_grant_expiring_body({ documentCount, expiresAt }, options)
			};
		case 'acceptance_expiring':
			return {
				subject: m.mail_acceptance_expiring_subject({}, options),
				text: m.mail_acceptance_expiring_body({ dueAt }, options)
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
				text: m.mail_subscription_confirm_body({ url }, options)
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
