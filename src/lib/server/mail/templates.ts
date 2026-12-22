import { m } from '../../paraglide/messages.js';
import { assertIsLocale } from '../../paraglide/runtime.js';
import { formatDay } from '../../format';
import type { MailAttachment } from './index';

export const MAIL_TEMPLATES = [
	'verify_request',
	'request_approved',
	'request_acceptance_required',
	'request_denied',
	'request_question',
	'sign_in',
	'invite',
	'grant_expiring',
	'acceptance_expiring',
	'staff_new_request',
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

export interface MailNoticeItem {
	title: string;
	url: string;
	isFallback: boolean;
	/** Optional: rows queued before it existed must still render. */
	fallbackLocale?: string;
}

export type MailPayload = Record<
	string,
	string | number | readonly MailAttachment[] | readonly MailNoticeItem[]
>;

function mailDay(value: unknown, locale: string): string {
	const text = String(value ?? '');
	const date = new Date(text);

	return text && !Number.isNaN(date.getTime()) ? formatDay(date, locale) : text;
}

// The drain job runs with no request in scope, so every message is given its locale explicitly.
export function renderTemplate(
	id: MailTemplate,
	locale: string,
	payload: MailPayload
): RenderedMail {
	const options = { locale: assertIsLocale(locale) };
	const url = String(payload.url ?? '');
	const documentCount = Number(payload.documentCount ?? 0);
	const agreementCount = Number(payload.agreementCount ?? 0);
	const expiresAt = mailDay(payload.expiresAt, options.locale);
	const agreement = String(payload.agreement ?? '');
	const dueAt = mailDay(payload.dueAt, options.locale);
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
			// Without a reply address a reply may go to a mailbox nobody reads.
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
			const items = (payload.items ?? []) as readonly MailNoticeItem[];
			const lines = items.map((item) => {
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
