import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../../src/lib/server/mail/templates';
import { MAIL_CONTEXT } from '../helpers/mail-context';

/**
 * The invitation mail, which is the one message in this product that arrives
 * from an organisation the reader never contacted. `sign_in` — a bare link and
 * nothing else — reads as phishing in that position, so `invite` exists to say
 * who sent it, what it opens, what may still be in the way, and how long it
 * lasts.
 */
const PAYLOAD = {
	organization: 'Acme GmbH',
	url: 'https://trust.example/de/access/verify?token=abc',
	documentCount: 4,
	linkTtlMinutes: 60
};

describe('the invitation mail', () => {
	it('names the sending organisation in the subject and the body', () => {
		// The point of splitting it from `sign_in`: an invitee who cannot tell
		// which company wrote to them has received a phishing mail as far as they
		// can tell, whatever it actually is.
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
			// An unsolicited mail cannot afford "expires shortly": a reader deciding
			// whether to trust it needs the term, in the words the portal uses.
			expect(mail.text, `${locale} validity`).toMatch(/1 (hour|Stunde)\b/);
		}
	});

	it('warns that an agreement may still stand in the way', () => {
		// The grant is inert until every recorded agreement is accepted, so an
		// invitee who clicks through and finds nothing downloadable has to be able
		// to recognise that as the expected next step rather than a broken link.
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
		// No existing template exposes staff identity to a requester, and the
		// inviting operator is internal. The organisation is what the invitee has
		// a relationship with.
		for (const locale of ['de', 'en'] as const) {
			const mail = renderTemplate(
				'invite',
				locale,
				{
					...PAYLOAD,
					// Not a payload field the template knows: if one is ever added, this
					// is the assertion that says so.
					staffName: 'Olga Operator'
				},
				MAIL_CONTEXT
			);

			expect(mail.text).not.toContain('Olga Operator');
			expect(mail.subject).not.toContain('Olga Operator');
		}
	});
});
