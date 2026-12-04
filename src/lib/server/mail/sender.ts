import { DEFAULT_MAIL_FROM } from '../config/parse';

/**
 * The sender the request page may name to a visitor, or null. Named only when
 * mail actually leaves this deployment — the same `SMTP_URL` test `getMailer()`
 * applies before `MailNotConfigured` — and never when it is the placeholder
 * default: "the sender is trust-center@localhost" sends a visitor looking for a
 * mail that was never addressed from anywhere real. Deployment configuration
 * only, so the page stays identical for every visitor.
 */
export function senderAddress(mail: { smtpUrl: string | undefined; from: string }): string | null {
	if (!mail.smtpUrl) return null;
	const from = mail.from.trim();
	return from === '' || from === DEFAULT_MAIL_FROM ? null : from;
}
