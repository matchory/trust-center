import type { MailContext } from '../../src/lib/server/mail/templates';

/** The deployment facts a drain renders every mail with, fixed for tests. */
export const MAIL_CONTEXT: MailContext = {
	organization: 'Acme Test',
	baseUrl: 'https://trust.example',
	linkTtlMinutes: 30,
	canRequest: true
};
