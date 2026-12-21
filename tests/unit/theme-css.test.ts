import { describe, expect, it } from 'vitest';
import { brandingCss, parseBranding } from '../../src/lib/server/content/branding';

const face = (
	weight: [number, number],
	style: 'normal' | 'italic' = 'normal',
	contentType = 'font/woff2'
) => ({
	storageKey: 'k',
	contentType,
	sha256: 'abcdef0123456789',
	weight: { min: weight[0], max: weight[1] },
	style
});

describe('brandingCss theme output', () => {
	it('emits one @font-face per stored face with a versioned same-origin URL', () => {
		const css = brandingCss(
			parseBranding({ fontFaces: [face([400, 400]), face([700, 700], 'italic')] })
		);
		expect(css).toContain(`src: url(/api/branding/font/400?v=abcdef012345) format('woff2')`);
		expect(css).toContain(`src: url(/api/branding/font/700-italic?v=abcdef012345)`);
		expect(css).toMatch(/font-weight: 700;\n\tfont-style: italic;/);
		expect(css).toContain('font-display: swap');
		expect(css).toMatch(/--ui-font-portal: 'Operator',/);
	});

	it('declares a variable face over its whole weight range', () => {
		const css = brandingCss(parseBranding({ fontFaces: [face([200, 800])] }));
		expect(css).toContain('font-weight: 200 800;');
		expect(css).toContain('url(/api/branding/font/200-800?v=abcdef012345)');
		expect(css).toMatch(/--ui-font-portal: 'Operator',/);
	});

	it('emits no font rules and no font variable without an upright face covering 400', () => {
		for (const fontFaces of [[face([700, 700])], [face([400, 400], 'italic')]]) {
			const css = brandingCss(parseBranding({ fontFaces }));
			expect(css).not.toContain('@font-face');
			expect(css).not.toContain('--ui-font-portal');
		}
	});

	it('reads a record stored one file per weight as upright static faces', () => {
		const file = { storageKey: 'k', contentType: 'font/woff2', sha256: 'abcdef0123456789' };
		const branding = parseBranding({ fonts: { '400': file, '700': file, '450': file } });
		expect(branding.fontFaces).toEqual([
			{ ...file, weight: { min: 400, max: 400 }, style: 'normal', fileName: null },
			{ ...file, weight: { min: 700, max: 700 }, style: 'normal', fileName: null }
		]);
		expect(brandingCss(branding)).toContain('url(/api/branding/font/400?v=abcdef012345)');
	});

	it('refuses a stored face whose weight or style is not one CSS can name', () => {
		expect(() => parseBranding({ fontFaces: [face([400, 1200])] })).toThrow();
		expect(() => parseBranding({ fontFaces: [face([700, 400])] })).toThrow();
		expect(() =>
			parseBranding({ fontFaces: [{ ...face([400, 400]), style: 'normal;}body{x:y' }] })
		).toThrow();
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
			brandingCss(parseBranding({ fontFaces: [face([400, 400], 'normal', contentType)] }));
		expect(font('font/woff')).toContain(`format('woff')`);
		expect(font('font/ttf')).toContain(`format('truetype')`);
		expect(font('font/otf')).toContain(`format('opentype')`);
	});
});
