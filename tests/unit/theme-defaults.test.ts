import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
	brandingForStorage,
	DEFAULT_COLOURS,
	parseBranding
} from '../../src/lib/server/content/branding';

describe('default colours', () => {
	it('are what a fresh install renders', () => {
		const fresh = parseBranding(undefined);
		expect({
			primaryColor: fresh.primaryColor,
			surfaceColor: fresh.surfaceColor,
			inkColor: fresh.inkColor
		}).toEqual(DEFAULT_COLOURS);
	});

	it("are the token layer's own accent, panel and ink, not new values", () => {
		const css = readFileSync(fileURLToPath(new URL('../../src/app.css', import.meta.url)), 'utf8');
		expect(css).toContain(`--ui-light-accent: ${DEFAULT_COLOURS.primaryColor};`);
		expect(css).toContain(`--ui-light-ink: ${DEFAULT_COLOURS.inkColor};`);
		expect(css).toContain(`--ui-light-panel: ${DEFAULT_COLOURS.surfaceColor};`);
	});

	it('are not stored when left unchanged', () => {
		const stored = brandingForStorage(parseBranding({ organizationName: 'Acme' }));
		expect(stored).not.toHaveProperty('primaryColor');
		expect(stored).not.toHaveProperty('surfaceColor');
		expect(stored).not.toHaveProperty('inkColor');
		expect(stored).toMatchObject({ organizationName: 'Acme' });
	});

	it('count as unchanged whatever their case', () => {
		const stored = brandingForStorage(
			parseBranding({ primaryColor: DEFAULT_COLOURS.primaryColor.toUpperCase() })
		);
		expect(stored).not.toHaveProperty('primaryColor');
	});

	it('leave a colour the operator chose in the stored record', () => {
		const stored = brandingForStorage(
			parseBranding({ primaryColor: '#7a1c80', inkColor: '#00162e' })
		);
		expect(stored).toMatchObject({ primaryColor: '#7a1c80', inkColor: '#00162e' });
		expect(stored).not.toHaveProperty('surfaceColor');
	});

	it('read back as the same branding', () => {
		const branding = parseBranding({ primaryColor: '#7a1c80', cornerStyle: 'crisp' });
		expect(parseBranding(brandingForStorage(branding))).toEqual(branding);
	});
});
