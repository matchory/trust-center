import { getConfig } from '../config';
import { createSmtpMailer } from './smtp';

export interface MailAttachment {
	filename: string;
	contentType: string;
	storageKey: string;
}

export interface OutgoingMail {
	to: string;
	from: string;
	subject: string;
	text: string;
	replyTo?: string;
	attachments?: readonly { filename: string; contentType: string; content: Uint8Array }[];
}

export interface MailAdapter {
	send(mail: OutgoingMail): Promise<{ providerId: string | undefined }>;
}

export class MailNotConfigured extends Error {
	constructor() {
		super('SMTP_URL is not set; no mail can be sent.');
		this.name = 'MailNotConfigured';
	}
}

let cached: MailAdapter | undefined;

/** Lazy: importing this must not require config. */
export function getMailer(): MailAdapter {
	const { mail } = getConfig();
	if (!mail.smtpUrl) throw new MailNotConfigured();
	return (cached ??= createSmtpMailer(mail.smtpUrl));
}

export { createSmtpMailer };
