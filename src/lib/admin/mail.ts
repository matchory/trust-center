import { m } from '#lib/paraglide/messages.js';
import type { MailErrorReason } from '#lib/server/db/schema/mail.ts';
import type { MailTemplate } from '#lib/server/mail/templates.ts';

/** The subject the recipient would see, where it names nothing of the message itself. */
const NAMES: Record<MailTemplate, () => string> = {
	verify_request: m.mail_verify_request_subject,
	request_approved: m.mail_request_approved_subject,
	request_acceptance_required: m.mail_request_acceptance_required_subject,
	request_approved_unavailable: m.mail_request_approved_unavailable_subject,
	request_denied: m.mail_request_denied_subject,
	request_question: m.mail_request_question_subject,
	sign_in: m.mail_sign_in_subject,
	invite: m.admin_mail_name_invite,
	access_started: m.mail_access_started_subject,
	grant_expiring: m.mail_grant_expiring_subject,
	acceptance_expiring: m.mail_acceptance_expiring_subject,
	staff_new_request: m.mail_staff_new_request_subject,
	staff_content_attention: m.mail_staff_content_attention_subject,
	nda_record: m.admin_mail_name_record,
	subscription_confirm: m.mail_subscription_confirm_subject,
	subscription_notice: m.mail_subscription_notice_subject,
	subscription_already: m.mail_subscription_already_subject
};

const REASONS: Record<MailErrorReason, () => string> = {
	recipient_rejected: m.admin_mail_reason_recipient_rejected,
	auth_failed: m.admin_mail_reason_auth_failed,
	rejected: m.admin_mail_reason_rejected,
	connection: m.admin_mail_reason_connection,
	timeout: m.admin_mail_reason_timeout,
	attachment_missing: m.admin_mail_reason_attachment_missing,
	other: m.admin_mail_reason_other
};

export const mailName = (template: MailTemplate): string => NAMES[template]();

export function mailFailure(reason: MailErrorReason, codes: string | null): string {
	return codes === null ? REASONS[reason]() : `${REASONS[reason]()} (${codes})`;
}
