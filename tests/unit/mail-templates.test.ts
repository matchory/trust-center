import { describe, expect, it } from 'vitest';
import { MAIL_TEMPLATES, renderTemplate } from '../../src/lib/server/mail/templates';
import type { MailPayload, MailTemplate } from '../../src/lib/server/mail/templates';
import { MAIL_CONTEXT } from '../helpers/mail-context';

const render = (id: MailTemplate, locale: string, payload: MailPayload) =>
	renderTemplate(id, locale, payload, MAIL_CONTEXT);

const SAMPLE = {
	url: 'https://t.example/a',
	documentCount: 2,
	agreementCount: 1,
	expiresAt: '2026-12-01',
	reason: 'a reason'
};

describe('renderTemplate', () => {
	it('renders the verification mail in the requested locale', () => {
		const de = render('verify_request', 'de', SAMPLE);
		const en = render('verify_request', 'en', SAMPLE);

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
				const rendered = render(id, locale, SAMPLE);

				expect(rendered.subject.length, `${id}/${locale} subject`).toBeGreaterThan(0);
				expect(rendered.text.length, `${id}/${locale} body`).toBeGreaterThan(0);
			}
		}
	});

	it('substitutes every placeholder it is given', () => {
		// A leftover {placeholder} in a sent mail is visible to the recipient.
		for (const id of MAIL_TEMPLATES) {
			for (const locale of ['de', 'en'] as const) {
				const rendered = render(id, locale, SAMPLE);

				expect(rendered.text, `${id}/${locale}`).not.toMatch(/\{[a-zA-Z]+\}/);
				expect(rendered.subject, `${id}/${locale}`).not.toMatch(/\{[a-zA-Z]+\}/);
			}
		}
	});

	it('tells an approved requester with an outstanding agreement where to go next', () => {
		// `request_approved` says access is ready. Under this phase an approval
		// sometimes means one step remains, and the two land the reader in
		// different places — so they are two templates, not one with a clause.
		const rendered = render('request_acceptance_required', 'en', {
			url: 'https://trust.example/en/access',
			documentCount: 3,
			agreementCount: 1
		});

		expect(rendered.subject).not.toBe(render('request_approved', 'en', SAMPLE).subject);
		expect(rendered.text).toContain('https://trust.example/en/access');
	});

	it('never offers documents where there are none, nor an agreement', () => {
		for (const locale of ['de', 'en'] as const) {
			const approved = 'request_approved_unavailable' as const;
			const waiting = render(approved, locale, { ...SAMPLE, documentCount: 0, expiresAt: '' });
			const running = render(approved, locale, { ...SAMPLE, documentCount: 0 });
			const invited = render('invite', locale, { ...SAMPLE, documentCount: 0 });
			for (const { text } of [waiting, running, invited]) {
				expect(text).toContain(SAMPLE.url);
				expect(text).not.toMatch(/\b0\b/);
			}
			// A term that has not begun has no end to name.
			expect(running.text).toMatch(/2026/);
			expect(waiting.text).not.toMatch(/2026|  /);
		}
	});

	it('renders the two locales differently for every template', () => {
		for (const id of MAIL_TEMPLATES) {
			const de = render(id, 'de', SAMPLE);
			const en = render(id, 'en', SAMPLE);

			expect(de.text, `${id} is not actually translated`).not.toBe(en.text);
		}
	});

	it('writes dates the way the mail language writes them', () => {
		// The payload holds an ISO day; "endet am 2026-12-01" was what German
		// recipients read before the renderer formatted it.
		expect(render('grant_expiring', 'de', SAMPLE).text).toContain('01.12.2026');
		expect(render('grant_expiring', 'en', SAMPLE).text).toContain('Dec 1, 2026');
		expect(render('grant_expiring', 'en', SAMPLE).text).not.toContain('2026-12-01');
	});

	it('chooses the singular for one document', () => {
		const one = { ...SAMPLE, documentCount: 1 };

		expect(render('grant_expiring', 'en', one).text).toContain('one document');
		expect(render('grant_expiring', 'de', one).text).toContain('einem Dokument');
		expect(render('grant_expiring', 'de', SAMPLE).text).toContain('2 Dokumenten');
	});
});

describe('subscription templates', () => {
	it('renders the confirmation mail with its link in both locales', () => {
		for (const locale of ['de', 'en']) {
			const mail = render('subscription_confirm', locale, {
				url: 'https://trust.example/de/subscribe/confirm?token=abc'
			});
			expect(mail.subject).toBeTruthy();
			expect(mail.text).toContain('https://trust.example/de/subscribe/confirm?token=abc');
		}
	});

	it('renders the notice from its structured items and the manage link', () => {
		const mail = render('subscription_notice', 'de', {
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
		const mail = render('subscription_notice', 'de', {
			url: 'https://trust.example/de/subscribe/manage?token=xyz',
			items: [{ title: 'Nur Deutsch', url: 'https://trust.example/de/updates#a', isFallback: true }]
		});
		expect(mail.text).toMatch(/anderen Sprache|another language/);
	});

	it('names the language an item fell back to, in the reader’s language', () => {
		const mail = render('subscription_notice', 'en', {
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
		const mail = render('subscription_already', 'de', {
			url: 'https://trust.example/de/subscribe/manage?token=xyz'
		});
		expect(mail.subject).toBeTruthy();
		expect(mail.text).toContain('https://trust.example/de/subscribe/manage?token=xyz');
	});
});

describe('the sender and the links a reader acts on', () => {
	it('names the organisation in every subject a requester or subscriber reads', () => {
		for (const id of MAIL_TEMPLATES) {
			if (id === 'staff_new_request') continue;
			for (const locale of ['de', 'en'] as const) {
				expect(render(id, locale, SAMPLE).subject, `${id}/${locale}`).toContain('Acme Test');
			}
		}
	});

	it('signs every external mail with the organisation and the portal in its language', () => {
		const mail = render('sign_in', 'de', SAMPLE);
		expect(mail.text.endsWith('\n\n-- \nAcme Test\nhttps://trust.example/de')).toBe(true);
		expect(render('staff_new_request', 'en', SAMPLE).text).not.toContain('-- \n');
	});

	it('links the expiry reminder to the request form', () => {
		expect(render('grant_expiring', 'en', SAMPLE).text).toContain(
			'https://trust.example/en/request\n'
		);
		expect(render('grant_expiring', 'de', SAMPLE).text).toContain(
			'https://trust.example/de/request\n'
		);
	});

	it('offers asking again only while something can be requested', () => {
		for (const locale of ['de', 'en'] as const) {
			const without = renderTemplate('grant_expiring', locale, SAMPLE, {
				...MAIL_CONTEXT,
				canRequest: false
			});
			expect(without.text).not.toContain('/request');
			expect(without.text).not.toMatch(/anfragen|ask for access/);
			expect(without.text).toContain(locale === 'de' ? '01.12.2026' : 'Dec 1, 2026');
		}
	});

	it('links the acceptance reminder to the sign-in form', () => {
		for (const locale of ['de', 'en'] as const) {
			expect(render('acceptance_expiring', locale, { dueAt: '2026-12-01' }).text).toContain(
				`https://trust.example/${locale}/request?resume=1`
			);
		}
	});

	it('tells an invitee that their access has begun, and asks for nothing', () => {
		const mail = render('access_started', 'en', { ...SAMPLE, linkTtlMinutes: 30 });
		expect(mail.text).toContain('2 documents until Dec 1, 2026');
		expect(mail.text).toContain(SAMPLE.url);
		expect(mail.text).toContain('valid for 30 minutes');
		// Once the link is spent, where the next one comes from.
		expect(mail.text).toContain('https://trust.example/en/request?resume=1');
		for (const locale of ['de', 'en'] as const) {
			const { text } = render('access_started', locale, { ...SAMPLE, documentCount: 1 });
			expect(text).not.toMatch(/agree|accept|Vereinbarung|zustimm|request has|Anfrage wurde/i);
			expect(text).toMatch(/one document|ein Dokument/);
		}
	});

	it('states the exact link lifetime, the row’s own before the deployment’s', () => {
		for (const id of [
			'verify_request',
			'sign_in',
			'request_approved',
			'request_acceptance_required',
			'request_approved_unavailable',
			'subscription_confirm',
			'invite',
			'access_started'
		] as const) {
			for (const locale of ['de', 'en'] as const) {
				expect(render(id, locale, SAMPLE).text, `${id}/${locale}`).toMatch(/30 minute/i);
				expect(render(id, locale, { ...SAMPLE, linkTtlMinutes: 45 }).text).toMatch(/45 minute/i);
			}
		}
	});

	it('says a lifetime of whole hours in hours, as the request page does', () => {
		expect(render('sign_in', 'en', { ...SAMPLE, linkTtlMinutes: 120 }).text).toContain(
			'valid for 2 hours'
		);
		expect(render('invite', 'de', { ...SAMPLE, linkTtlMinutes: 60 }).text).toContain(
			'1 Stunde gültig'
		);
		expect(render('sign_in', 'en', { ...SAMPLE, linkTtlMinutes: 90 }).text).toContain(
			'valid for 90 minutes'
		);
	});

	it('sends a denial without a reason as a whole sentence, not a dangling paragraph', () => {
		for (const locale of ['de', 'en'] as const) {
			const bare = render('request_denied', locale, { reason: '  ' });
			const withReason = render('request_denied', locale, SAMPLE);
			expect(withReason.text).toContain('a reason');
			expect(bare.text.split('\n\n-- ')[0]!.endsWith('.')).toBe(true);
		}
	});
});
