import { describe, expect, it } from 'vitest';
import { MAIL_TEMPLATES, renderTemplate } from '../../src/lib/server/mail/templates';

const SAMPLE = {
	url: 'https://t.example/a',
	documentCount: 2,
	agreementCount: 1,
	expiresAt: '2026-12-01',
	reason: 'a reason'
};

describe('renderTemplate', () => {
	it('renders the verification mail in the requested locale', () => {
		const de = renderTemplate('verify_request', 'de', SAMPLE);
		const en = renderTemplate('verify_request', 'en', SAMPLE);

		expect(de.subject).not.toBe(en.subject);
		expect(de.text).toContain(SAMPLE.url);
		expect(en.text).toContain(SAMPLE.url);
	});

	it('renders every declared template in every served locale', () => {
		// A template added without its German string is a defect that ships
		// silently otherwise — the fallback is an English mail to a German
		// prospect, which is exactly what spec §7 exists to prevent.
		for (const id of MAIL_TEMPLATES) {
			for (const locale of ['de', 'en'] as const) {
				const rendered = renderTemplate(id, locale, SAMPLE);

				expect(rendered.subject.length, `${id}/${locale} subject`).toBeGreaterThan(0);
				expect(rendered.text.length, `${id}/${locale} body`).toBeGreaterThan(0);
			}
		}
	});

	it('substitutes every placeholder it is given', () => {
		// A leftover {placeholder} in a sent mail is visible to the recipient.
		for (const id of MAIL_TEMPLATES) {
			for (const locale of ['de', 'en'] as const) {
				const rendered = renderTemplate(id, locale, SAMPLE);

				expect(rendered.text, `${id}/${locale}`).not.toMatch(/\{[a-zA-Z]+\}/);
				expect(rendered.subject, `${id}/${locale}`).not.toMatch(/\{[a-zA-Z]+\}/);
			}
		}
	});

	it('tells an approved requester with an outstanding agreement where to go next', () => {
		// `request_approved` says access is ready. Under this phase an approval
		// sometimes means one step remains, and the two land the reader in
		// different places — so they are two templates, not one with a clause.
		const rendered = renderTemplate('request_acceptance_required', 'en', {
			url: 'https://trust.example/en/access',
			documentCount: 3,
			agreementCount: 1
		});

		expect(rendered.subject).not.toBe(renderTemplate('request_approved', 'en', SAMPLE).subject);
		expect(rendered.text).toContain('https://trust.example/en/access');
	});

	it('renders the two locales differently for every template', () => {
		for (const id of MAIL_TEMPLATES) {
			const de = renderTemplate(id, 'de', SAMPLE);
			const en = renderTemplate(id, 'en', SAMPLE);

			expect(de.text, `${id} is not actually translated`).not.toBe(en.text);
		}
	});

	it('writes dates the way the mail language writes them', () => {
		// The payload holds an ISO day; "endet am 2026-12-01" was what German
		// recipients read before the renderer formatted it.
		expect(renderTemplate('grant_expiring', 'de', SAMPLE).text).toContain('01.12.2026');
		expect(renderTemplate('grant_expiring', 'en', SAMPLE).text).toContain('Dec 1, 2026');
		expect(renderTemplate('grant_expiring', 'en', SAMPLE).text).not.toContain('2026-12-01');
	});

	it('chooses the singular for one document', () => {
		const one = { ...SAMPLE, documentCount: 1 };

		expect(renderTemplate('grant_expiring', 'en', one).text).toContain('one document');
		expect(renderTemplate('grant_expiring', 'de', one).text).toContain('einem Dokument');
		expect(renderTemplate('grant_expiring', 'de', SAMPLE).text).toContain('2 Dokumenten');
	});
});

describe('subscription templates', () => {
	it('renders the confirmation mail with its link in both locales', () => {
		for (const locale of ['de', 'en']) {
			const mail = renderTemplate('subscription_confirm', locale, {
				url: 'https://trust.example/de/subscribe/confirm?token=abc'
			});
			expect(mail.subject).toBeTruthy();
			expect(mail.text).toContain('https://trust.example/de/subscribe/confirm?token=abc');
		}
	});

	it('renders the notice from its structured items and the manage link', () => {
		const mail = renderTemplate('subscription_notice', 'de', {
			url: 'https://trust.example/de/subscribe/manage?token=xyz',
			items: [
				{
					title: 'Neue Unterauftragsverarbeiter',
					url: 'https://trust.example/de/updates#sub-1',
					isFallback: false
				}
			]
		});
		expect(mail.text).toContain('Neue Unterauftragsverarbeiter');
		expect(mail.text).toContain('https://trust.example/de/updates#sub-1');
		expect(mail.text).toContain('https://trust.example/de/subscribe/manage?token=xyz');
	});

	// The label is chosen here rather than by the notify job, so it renders in
	// the row's locale at send time — and a correction to the wording reaches
	// mail that is already queued.
	it('labels an item that fell back to another language', () => {
		const mail = renderTemplate('subscription_notice', 'de', {
			url: 'https://trust.example/de/subscribe/manage?token=xyz',
			items: [{ title: 'Nur Deutsch', url: 'https://trust.example/de/updates#a', isFallback: true }]
		});
		expect(mail.text).toMatch(/anderen Sprache|another language/);
	});

	it('names the language an item fell back to, in the reader’s language', () => {
		const mail = renderTemplate('subscription_notice', 'en', {
			url: 'https://trust.example/en/subscribe/manage?token=xyz',
			items: [
				{
					title: 'Nur Deutsch',
					url: 'https://trust.example/en/updates#a',
					isFallback: true,
					fallbackLocale: 'de'
				}
			]
		});
		expect(mail.text).toContain('Nur Deutsch (only available in German)');
	});

	// P4.4: this template exists so the confirmed case is indistinguishable from
	// the other two, and it carries the manage link because that is the recovery
	// path for a subscriber who has lost every mail we sent.
	it('renders the already-subscribed mail with the manage link', () => {
		const mail = renderTemplate('subscription_already', 'de', {
			url: 'https://trust.example/de/subscribe/manage?token=xyz'
		});
		expect(mail.subject).toBeTruthy();
		expect(mail.text).toContain('https://trust.example/de/subscribe/manage?token=xyz');
	});
});
