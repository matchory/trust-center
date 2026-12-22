import { DEFAULT_MAIL_FROM } from '../config/parse';

export function senderAddress(mail: { smtpUrl: string | undefined; from: string }): string | null {
	if (!mail.smtpUrl) return null;
	const from = mail.from.trim();
	return from === '' || from === DEFAULT_MAIL_FROM ? null : from;
}
