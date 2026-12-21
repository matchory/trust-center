import { describe, expect, it } from 'vitest';
import { HOME_LEAD_MAX, HOME_TITLE_MAX } from '../../src/lib/content-types';
import { brandingCss, pageBranding, parseBranding } from '../../src/lib/server/content/branding';

describe('parseBranding', () => {
	it('fills every field on a fresh install', () => {
		const branding = parseBranding(undefined);
		expect(branding.organizationName).toBe('Trust Center');
		expect(branding.primaryColor).toBe('#1c6b80');
		expect(branding.surfaceColor).toBe('#ffffff');
		expect(branding.inkColor).toBe('#14181f');
		expect(branding.logoStorageKey).toBeNull();
	});

	it('parses a value stored before the theme fields existed', () => {
		const branding = parseBranding({
			organizationName: 'Matchory',
			primaryColor: '#0F62FE',
			surfaceColor: '#FAFAFA',
			inkColor: '#171717',
			logoStorageKey: null,
			logoContentType: null,
			imprintUrl: null,
			privacyUrl: null,
			contactEmail: null
		});

		expect(branding).toMatchObject({
			primaryColor: '#0F62FE',
			actionColor: null,
			cornerStyle: 'soft',
			bodyWeight: 'regular',
			fontFaces: [],
			googleFont: null,
			darkLogoStorageKey: null,
			darkLogoContentType: null,
			securityContactEmail: null,
			vulnerabilityPolicyUrl: null,
			statusPageUrl: null,
			homeTitle: {},
			homeLead: {},
			savedAt: null
		});
	});

	// Per locale, each optional: a locale with no entry shows the product's own
	// string. The limits are what the overflow sweep measures the home page at.
	it('keeps the home title and lead per locale, within their limits', () => {
		const branding = parseBranding({
			homeTitle: { de: 'Sicherheit bei Nordwind' },
			homeLead: { en: 'Everything a reviewer needs.' }
		});
		expect(branding.homeTitle).toEqual({ de: 'Sicherheit bei Nordwind' });
		expect(branding.homeLead).toEqual({ en: 'Everything a reviewer needs.' });

		expect(() => parseBranding({ homeTitle: { en: 'x'.repeat(HOME_TITLE_MAX + 1) } })).toThrow();
		expect(() => parseBranding({ homeLead: { en: 'x'.repeat(HOME_LEAD_MAX + 1) } })).toThrow();
		expect(() => parseBranding({ homeTitle: { en: '' } })).toThrow();
	});

	it('rejects a non-https vulnerability policy or status page URL', () => {
		expect(() => parseBranding({ vulnerabilityPolicyUrl: 'http://example.com/vdp' })).toThrow();
		expect(() => parseBranding({ statusPageUrl: 'http://status.example.com' })).toThrow();
	});

	it('keeps valid stored values', () => {
		const branding = parseBranding({
			organizationName: 'Matchory',
			primaryColor: '#0F62FE',
			surfaceColor: '#FAFAFA',
			inkColor: '#171717',
			logoStorageKey: null,
			logoContentType: null,
			imprintUrl: 'https://matchory.com/impressum',
			privacyUrl: null,
			contactEmail: 'security@matchory.com'
		});

		expect(branding.organizationName).toBe('Matchory');
		expect(branding.primaryColor).toBe('#0F62FE');
	});

	it('rejects a colour that is not a six-digit hex value', () => {
		// The value is interpolated into a stylesheet, so anything that could
		// close a declaration block has to be refused at the boundary.
		expect(() => parseBranding({ primaryColor: 'red; } body { display:none' })).toThrow();
		expect(() => parseBranding({ primaryColor: '#fff' })).toThrow();
	});

	it('rejects a non-https imprint URL', () => {
		expect(() => parseBranding({ imprintUrl: 'javascript:alert(1)' })).toThrow();
	});
});

describe('brandingCss', () => {
	it('emits the custom properties the components read', () => {
		const css = brandingCss(parseBranding({ primaryColor: '#0F62FE' }));
		expect(css).toContain('--tc-primary: #0F62FE');
		expect(css).toContain(':root');
	});
});

describe('pageBranding logo addresses', () => {
	it('are versioned by the stored object, so a replaced logo is a new URL', () => {
		const first = pageBranding(
			parseBranding({ logoStorageKey: 'aa/aa/first', logoContentType: 'image/png' })
		);
		const second = pageBranding(
			parseBranding({ logoStorageKey: 'bb/bb/second', logoContentType: 'image/png' })
		);

		expect(first.logoUrl).toMatch(/^\/api\/branding\/logo\?v=[0-9a-f]{12}$/);
		expect(second.logoUrl).not.toBe(first.logoUrl);
		// A digest, never the key: page data must not carry a storage key.
		expect(first.logoUrl).not.toContain('first');
	});

	it('are null when there is no logo', () => {
		const none = pageBranding(parseBranding({}));
		expect(none.logoUrl).toBeNull();
		expect(none.darkLogoUrl).toBeNull();
	});
});
