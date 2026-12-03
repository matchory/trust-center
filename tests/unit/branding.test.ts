import { describe, expect, it } from 'vitest';
import { brandingCss, parseBranding } from '../../src/lib/server/content/branding';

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
			fonts: {},
			darkLogoStorageKey: null,
			darkLogoContentType: null,
			securityContactEmail: null,
			vulnerabilityPolicyUrl: null,
			statusPageUrl: null,
			savedAt: null
		});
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
