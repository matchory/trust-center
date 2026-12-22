import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../../src/lib/server/mail/templates';
import { MAIL_CONTEXT } from '../helpers/mail-context';

const PAYLOAD = {
	organization: 'Acme GmbH',
	url: 'https://trust.example/de/access/verify?token=abc',
	documentCount: 4,
	linkTtlMinutes: 60
};

describe('the invitation mail', () => {
	it('names the sending organisation in the subject and the body', () => {
		for (const locale of ['de', 'en'] as const) {
			const mail = renderTemplate('invite', locale, PAYLOAD, MAIL_CONTEXT);

			expect(mail.subject, `${locale} subject`).toContain('Acme GmbH');
			expect(mail.text, `${locale} body`).toContain('Acme GmbH');
		}
	});

	it('carries the link, what it opens, and how long it lasts', () => {
		for (const locale of ['de', 'en'] as const) {
			const mail = renderTemplate('invite', locale, PAYLOAD, MAIL_CONTEXT);

			expect(mail.text, `${locale} link`).toContain(PAYLOAD.url);
			expect(mail.text, `${locale} count`).toContain('4');
			expect(mail.text, `${locale} validity`).toMatch(/1 (hour|Stunde)\b/);
		}
	});

	it('warns that an agreement may still stand in the way', () => {
		expect(renderTemplate('invite', 'en', PAYLOAD, MAIL_CONTEXT).text).toMatch(/agreement/i);
		expect(renderTemplate('invite', 'de', PAYLOAD, MAIL_CONTEXT).text).toMatch(/Vereinbarung/i);
	});

	it('is a real translation rather than a gloss of one language', () => {
		const de = renderTemplate('invite', 'de', PAYLOAD, MAIL_CONTEXT);
		const en = renderTemplate('invite', 'en', PAYLOAD, MAIL_CONTEXT);

		expect(de.subject).not.toBe(en.subject);
		expect(de.text).not.toBe(en.text);
	});

	it('names no staff member', () => {
		for (const locale of ['de', 'en'] as const) {
			const mail = renderTemplate(
				'invite',
				locale,
				{
					...PAYLOAD,
					// Not a payload field the template knows; this fails if one is ever added.
					staffName: 'Olga Operator'
				},
				MAIL_CONTEXT
			);

			expect(mail.text).not.toContain('Olga Operator');
			expect(mail.subject).not.toContain('Olga Operator');
		}
	});
});
