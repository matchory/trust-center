import { describe, expect, it } from 'vitest';
import { parseBranding, type Branding } from '../../src/lib/server/content/branding';
import { securityTxt, securityTxtExpiry } from '../../src/lib/server/content/security-txt';

const SAVED = '2026-12-02T09:30:15.123Z';
const NOW = new Date('2026-12-03T00:00:00Z');

const branding = (patch: Partial<Branding> = {}): Branding =>
	parseBranding({
		securityContactEmail: 'security@acme.example',
		vulnerabilityPolicyUrl: 'https://acme.example/security-policy',
		savedAt: SAVED,
		...patch
	});

const input = (patch: Partial<Branding> = {}, baseUrl = 'https://trust.acme.example') => ({
	branding: branding(patch),
	baseUrl,
	locales: ['de', 'en'],
	now: NOW
});

describe('securityTxt', () => {
	it('writes the whole file for a complete branding value', () => {
		expect(securityTxt(input())).toBe(
			[
				'Contact: mailto:security@acme.example',
				'Policy: https://acme.example/security-policy',
				'Preferred-Languages: de, en',
				'Canonical: https://trust.acme.example/.well-known/security.txt',
				'Expires: 2027-12-02T09:30:15Z',
				''
			].join('\n')
		);
	});

	it('leaves out the Policy line, and leaves no blank line, when no policy is set', () => {
		const text = securityTxt(input({ vulnerabilityPolicyUrl: null }))!;
		expect(text).not.toContain('Policy:');
		expect(text).not.toContain('\n\n');
	});

	it('is null without a contact', () => {
		expect(securityTxt(input({ securityContactEmail: null }))).toBeNull();
	});

	it('is null without savedAt: there is no honest expiry', () => {
		expect(securityTxt(input({ savedAt: null }))).toBeNull();
	});

	it('is null for an unparseable savedAt', () => {
		const value = { ...branding(), savedAt: 'not a date' };
		expect(securityTxt({ ...input(), branding: value })).toBeNull();
	});

	it('is null once the expiry has passed', () => {
		const late = new Date('2027-12-02T09:30:16Z');
		expect(securityTxt({ ...input(), now: late })).toBeNull();
		expect(securityTxt({ ...input(), now: new Date(late.getTime() - 1000) })).not.toBeNull();
	});

	it('is null at the very instant it expires, and published a millisecond before', () => {
		const expiry = securityTxtExpiry(SAVED)!;
		expect(securityTxt({ ...input(), now: expiry })).toBeNull();
		expect(securityTxt({ ...input(), now: new Date(expiry.getTime() - 1) })).not.toBeNull();
	});

	// U+0085 (NEL) is a C1 control some readers break a line on; U+2028 is the
	// Unicode line separator. Written as escapes: a literal one is invisible.
	it.each(['\n', '\r', '\u0000', '\u0007', '\u0085', '\u2028'])(
		'refuses a contact or policy holding a control character (%j)',
		(control) => {
			// Built directly: the schema would reject these, and the function must
			// not depend on it, because a second line here is a forged field.
			const forged = `security@acme.example${control}Expires: 2099-01-01T00:00:00Z`;
			expect(
				securityTxt({ ...input(), branding: { ...branding(), securityContactEmail: forged } })
			).toBeNull();
			const url = `https://acme.example/p${control}Contact: mailto:evil@example.com`;
			expect(
				securityTxt({ ...input(), branding: { ...branding(), vulnerabilityPolicyUrl: url } })
			).toBeNull();
		}
	);

	it.each(['\n', '\u0085', '\u2028'])(
		'refuses a base URL or locale holding a control character (%j)',
		(control) => {
			// Both are validated config; the function still does not lean on it.
			expect(
				securityTxt({ ...input(), baseUrl: `https://trust.acme.example${control}Expires: x` })
			).toBeNull();
			expect(securityTxt({ ...input(), locales: ['de', `en${control}Contact: x`] })).toBeNull();
		}
	);

	it('ends with exactly one LF and holds no CR and no BOM', () => {
		const text = securityTxt(input())!;
		expect(text.endsWith('\n')).toBe(true);
		expect(text.endsWith('\n\n')).toBe(false);
		expect(text).not.toContain('\r');
		expect(text).not.toContain('\ufeff');
	});

	it('does not double the slash when the base URL ends in one', () => {
		const text = securityTxt(input({}, 'https://trust.acme.example/'))!;
		expect(text).toContain('Canonical: https://trust.acme.example/.well-known/security.txt\n');
		expect(text).not.toContain('//.well-known');
	});
});

describe('securityTxtExpiry', () => {
	it('is one year after savedAt', () => {
		expect(securityTxtExpiry(SAVED)?.toISOString()).toBe('2027-12-02T09:30:15.123Z');
	});

	it('moves a leap day to 1 March, which is what setUTCFullYear yields', () => {
		// 2029 has no 29 February. The settings page and the file share this
		// function, so whatever it yields is what both show.
		expect(securityTxtExpiry('2028-02-29T10:00:00Z')?.toISOString()).toBe(
			'2029-03-01T10:00:00.000Z'
		);
		const text = securityTxt({ ...input({ savedAt: '2028-02-29T10:00:00Z' }), now: NOW });
		expect(text).toContain('Expires: 2029-03-01T10:00:00Z\n');
	});

	it('is null when there is nothing to date it from', () => {
		expect(securityTxtExpiry(null)).toBeNull();
		expect(securityTxtExpiry('nope')).toBeNull();
	});
});
