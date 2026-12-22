import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../../src/lib/server/mail/templates';

const PAYLOAD = {
	organization: 'Acme GmbH',
	url: 'https://trust.example/de/access/verify?token=abc',
	documentCount: 4,
	linkTtlMinutes: 60
};

describe('the invitation mail', () => {
	it('names the sending organisation in the subject and the body', () => {
		for (const locale of ['de', 'en'] as const) {
			const mail = renderTemplate('invite', locale, PAYLOAD);

			expect(mail.subject, `${locale} subject`).toContain('Acme GmbH');
			expect(mail.text, `${locale} body`).toContain('Acme GmbH');
		}
	});

	it('carries the link, what it opens, and how long it lasts', () => {
		for (const locale of ['de', 'en'] as const) {
			const mail = renderTemplate('invite', locale, PAYLOAD);

			expect(mail.text, `${locale} link`).toContain(PAYLOAD.url);
			expect(mail.text, `${locale} count`).toContain('4');
			expect(mail.text, `${locale} validity`).toContain('60');
		}
	});

	it('warns that an agreement may still stand in the way', () => {
		expect(renderTemplate('invite', 'en', PAYLOAD).text).toMatch(/agreement/i);
		expect(renderTemplate('invite', 'de', PAYLOAD).text).toMatch(/Vereinbarung/i);
	});

	it('is a real translation rather than a gloss of one language', () => {
		const de = renderTemplate('invite', 'de', PAYLOAD);
		const en = renderTemplate('invite', 'en', PAYLOAD);

		expect(de.subject).not.toBe(en.subject);
		expect(de.text).not.toBe(en.text);
	});

	it('names no staff member', () => {
		for (const locale of ['de', 'en'] as const) {
			const mail = renderTemplate('invite', locale, {
				...PAYLOAD,
				staffName: 'Olga Operator'
			});

			expect(mail.text).not.toContain('Olga Operator');
			expect(mail.subject).not.toContain('Olga Operator');
		}
	});
});
