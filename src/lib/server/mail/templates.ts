import { m } from '../../paraglide/messages.js';
import { assertIsLocale } from '../../paraglide/runtime.js';
import { formatDay } from '../../format';
import { localizePath } from '../../i18n/locale';
import type { AppPath } from '../../page-path';
import { linkLifetime } from '../../portal/lifetime';
import type { MailAttachment } from './index';

export const MAIL_TEMPLATES = [
	'verify_request',
	'request_approved',
	'request_acceptance_required',
	'request_approved_unavailable',
	'request_denied',
	'request_question',
	'sign_in',
	'invite',
	'access_started',
	'grant_expiring',
	'acceptance_expiring',
	'staff_new_request',
	'staff_content_attention',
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
	fallbackLocale?: string;
}

export interface MailAttentionItem {
	title: string;
	url: string;
	kind: 'expiring' | 'expired' | 'review_due' | 'review_overdue' | 'never_reviewed';
	/** A day, `YYYY-MM-DD`. */
	date?: string;
}

export type MailPayload = Record<
	string,
	| string
	| number
	| readonly MailAttachment[]
	| readonly MailNoticeItem[]
	| readonly MailAttentionItem[]
>;

/** Resolved when a mail is sent, not queued, so a rename reaches mail still waiting. */
export interface MailContext {
	organization: string;
	baseUrl: string;
	/** For a row without a `linkTtlMinutes` of its own, which wins. */
	linkTtlMinutes: number;
	canRequest: boolean;
}

const EXTERNAL: ReadonlySet<MailTemplate> = new Set(
	MAIL_TEMPLATES.filter((id) => !id.startsWith('staff_'))
);

function mailDay(value: unknown, locale: string): string {
	const text = String(value ?? '');
	const date = new Date(text);

	return text && !Number.isNaN(date.getTime()) ? formatDay(date, locale) : text;
}

// The drain job runs with no request in scope, so every message is given its locale explicitly.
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
		subject: id === 'invite' ? rendered.subject : `${context.organization}: ${rendered.subject}`,
		// "-- " is the signature delimiter mail clients recognise.
		text: `${rendered.text}\n\n-- \n${context.organization}\n${portalUrl}`
	};
}

function renderBody(
	id: MailTemplate,
	locale: string,
	payload: MailPayload,
	context: MailContext
): RenderedMail {
	const options = { locale: assertIsLocale(locale) };
	const url = String(payload.url ?? '');
	const documentCount = Number(payload.documentCount ?? 0);
	const answersOnly = documentCount === 0 && Number(payload.answerCount ?? 0) > 0;
	const agreementCount = Number(payload.agreementCount ?? 0);
	const expiresAt = mailDay(payload.expiresAt, options.locale);
	const agreement = String(payload.agreement ?? '');
	const dueAt = mailDay(payload.dueAt, options.locale);
	const organization = String(payload.organization ?? context.organization);
	const lifetime = linkLifetime(
		Number(payload.linkTtlMinutes ?? context.linkTtlMinutes),
		options.locale
	);
	const portalPath = (path: AppPath) => `${context.baseUrl}${localizePath(path, locale)}`;

	switch (id) {
		case 'verify_request':
			return {
				subject: m.mail_verify_request_subject({}, options),
				text: m.mail_verify_request_body({ url, lifetime }, options)
			};
		case 'request_approved':
			return {
				subject: answersOnly
					? m.mail_request_approved_unavailable_subject({}, options)
					: m.mail_request_approved_subject({}, options),
				text: (answersOnly ? m.mail_request_approved_body_answers : m.mail_request_approved_body)(
					{ url, documentCount, expiresAt, lifetime, signInUrl: portalPath('/request?resume=1') },
					options
				)
			};
		case 'request_acceptance_required':
			return {
				subject: m.mail_request_acceptance_required_subject({}, options),
				text: m.mail_request_acceptance_required_body({ url, agreementCount, lifetime }, options)
			};
		case 'request_approved_unavailable':
			return {
				subject: m.mail_request_approved_unavailable_subject({}, options),
				text: expiresAt
					? m.mail_request_approved_unavailable_body_running({ url, expiresAt, lifetime }, options)
					: m.mail_request_approved_unavailable_body({ url, lifetime }, options)
			};
		case 'request_denied': {
			const reason = String(payload.reason ?? '').trim();
			return {
				subject: m.mail_request_denied_subject({}, options),
				text: reason
					? m.mail_request_denied_body({ reason }, options)
					: m.mail_request_denied_body_no_reason({}, options)
			};
		}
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
				text: m.mail_sign_in_body({ url, lifetime }, options)
			};
		case 'invite':
			return {
				subject: m.mail_invite_subject({ organization }, options),
				text: answersOnly
					? m.mail_invite_body_answers({ organization, url, lifetime }, options)
					: documentCount > 0
						? m.mail_invite_body({ organization, documentCount, url, lifetime }, options)
						: m.mail_invite_body_unavailable({ organization, url, lifetime }, options)
			};
		case 'access_started':
			return {
				subject: m.mail_access_started_subject({}, options),
				text: (answersOnly ? m.mail_access_started_body_answers : m.mail_access_started_body)(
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
					{ dueAt, url: portalPath('/request?resume=1') },
					options
				)
			};
		case 'staff_new_request':
			return {
				subject: m.mail_staff_new_request_subject({}, options),
				text: m.mail_staff_new_request_body({ url }, options)
			};
		case 'staff_content_attention': {
			const items = (payload.items ?? []) as readonly MailAttentionItem[];
			const reason = {
				expiring: m.documents_valid_until,
				expired: m.mail_expired_on,
				review_due: m.mail_review_due,
				review_overdue: m.mail_review_overdue,
				never_reviewed: m.mail_never_reviewed
			};
			const lines = items.map(({ title, url, kind, date }) =>
				[title, reason[kind]({ date: mailDay(date, options.locale) }, options), url].join('\n')
			);
			return {
				subject: m.mail_staff_content_attention_subject({}, options),
				text: m.mail_staff_content_attention_body({ items: lines.join('\n\n'), url }, options)
			};
		}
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
