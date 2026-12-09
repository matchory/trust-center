import { describe, expect, it } from 'vitest';
import { brandingCss, parseBranding } from '../../src/lib/server/content/branding';

describe('brandingCss theme output', () => {
	it('emits one @font-face per uploaded weight with a versioned same-origin URL', () => {
		const css = brandingCss(
			parseBranding({
				fonts: { '400': { storageKey: 'k', contentType: 'font/woff2', sha256: 'abcdef0123456789' } }
			})
		);
		expect(css).toContain(`src: url(/api/branding/font/400?v=abcdef012345) format('woff2')`);
		expect(css).toContain('font-display: swap');
		expect(css).toMatch(/--ui-font-portal: 'Operator',/);
	});

	it('emits no font rules and no font variable without a 400 weight', () => {
		const css = brandingCss(
			parseBranding({
				fonts: { '700': { storageKey: 'k', contentType: 'font/ttf', sha256: 'a'.repeat(64) } }
			})
		);
		expect(css).not.toContain('@font-face');
		expect(css).not.toContain('--ui-font-portal');
	});

	it('declares only the five known weights, whatever else the record holds', () => {
		const file = { storageKey: 'k', contentType: 'font/woff2', sha256: 'a'.repeat(64) };
		// Built past the schema: the weight is written into the CSS unescaped.
		const branding = parseBranding({ fonts: { '400': file } });
		const css = brandingCss({
			...branding,
			fonts: { ...branding.fonts, '400;}body{x:y': file } as never
		});

		expect(css.match(/@font-face/g)).toHaveLength(1);
		expect(css).not.toContain('body{');
	});

	it('maps corner style and body weight', () => {
		const css = brandingCss(parseBranding({ cornerStyle: 'crisp', bodyWeight: 'light' }));
		expect(css).toContain('--ui-radius: 4px');
		expect(css).toContain('--ui-body-weight: 300');
	});

	it('writes the action ramp into the ramp layer under the doubled selector', () => {
		const css = brandingCss(parseBranding({ actionColor: '#e89500', inkColor: '#00162e' }));
		expect(css).toMatch(/:root:root \{[^}]*--ui-light-action: #e89500/s);
		expect(css).not.toMatch(/--ui-action:/);
	});

	it('emits no action overrides when the saved action colour has no legible ink', () => {
		// Mid-grey on mid-grey ink: neither ink nor white reaches 4.5:1.
		const css = brandingCss(parseBranding({ actionColor: '#808080', inkColor: '#8a8a8a' }));
		expect(css).not.toContain('--ui-light-action');
		expect(css).not.toContain('--ui-dark-action');
	});

	it('picks the font format hint from the content type', () => {
		const font = (contentType: string) =>
			brandingCss(
				parseBranding({
					fonts: { '400': { storageKey: 'k', contentType, sha256: 'a'.repeat(64) } }
				})
			);
		expect(font('font/woff')).toContain(`format('woff')`);
		expect(font('font/ttf')).toContain(`format('truetype')`);
		expect(font('font/otf')).toContain(`format('opentype')`);
	});
});
