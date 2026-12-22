import type { MailContext } from '../../src/lib/server/mail/templates';

export const MAIL_CONTEXT: MailContext = {
	organization: 'Acme Test',
	baseUrl: 'https://trust.example',
	linkTtlMinutes: 30,
	canRequest: true
};
