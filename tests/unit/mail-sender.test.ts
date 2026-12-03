import { describe, expect, it } from 'vitest';
import { DEFAULT_MAIL_FROM } from '../../src/lib/server/config/parse';
import { senderAddress } from '../../src/lib/server/mail/sender';

describe('senderAddress', () => {
	it('names the configured sender when mail is sent', () => {
		expect(senderAddress({ smtpUrl: 'smtp://mail.example:25', from: 'trust@acme.example' })).toBe(
			'trust@acme.example'
		);
	});

	it('names nobody when no mail leaves the deployment', () => {
		expect(senderAddress({ smtpUrl: undefined, from: 'trust@acme.example' })).toBeNull();
	});

	it('never names the placeholder default', () => {
		expect(
			senderAddress({ smtpUrl: 'smtp://mail.example:25', from: DEFAULT_MAIL_FROM })
		).toBeNull();
	});
});
