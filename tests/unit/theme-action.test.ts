import { describe, expect, it } from 'vitest';
import { parseBranding } from '../../src/lib/server/content/branding';
import { actionRamp, themeIssues } from '../../src/lib/server/content/theme';
import { contrastRatio } from '../../src/lib/contrast';

// The ramp is derived with branding.ts's own luminance arithmetic, so every
// ratio below is recomputed with contrast.ts, which shares none of it.
const INK = '#14181f';
const LEVELS = [0, 36, 73, 109, 146, 182, 219, 255];
const CUBE = LEVELS.flatMap((r) =>
	LEVELS.flatMap((g) =>
		LEVELS.map((b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`)
	)
);

describe('actionRamp', () => {
	it('keeps a bright action colour and picks the ink that reads on it', () => {
		const ramp = actionRamp({
			primaryColor: '#1e8ea5',
			actionColor: '#e89500',
			inkColor: '#00162e'
		})!;
		expect(ramp.light.action).toBe('#e89500');
		expect(ramp.light.actionInk).toBe('#00162e');
		expect(contrastRatio(ramp.light.action, ramp.light.actionInk)).toBeGreaterThanOrEqual(4.5);
	});

	it('falls back to the accent when no action colour is set', () => {
		const ramp = actionRamp({ primaryColor: '#1c6b80', actionColor: null, inkColor: INK })!;
		expect(ramp.light.actionInk).toBe('#ffffff');
	});

	it('returns null when neither ink nor white reaches 4.5:1', () => {
		expect(
			actionRamp({ primaryColor: '#1c6b80', actionColor: '#808080', inkColor: '#707070' })
		).toBeNull();
	});

	it.each(['#ffffff', '#000000'])('is usable for %s', (actionColor) => {
		const ramp = actionRamp({ primaryColor: '#1c6b80', actionColor, inkColor: INK })!;
		expect(ramp).not.toBeNull();
		expect(contrastRatio(ramp.light.action, ramp.light.actionInk)).toBeGreaterThanOrEqual(4.5);
		expect(contrastRatio(ramp.light.actionHover, ramp.light.actionInk)).toBeGreaterThanOrEqual(4.5);
	});

	it('reaches 4.5:1 for ink on action and on hover across 512 colours that are accepted', () => {
		const failures: string[] = [];
		let accepted = 0;

		for (const actionColor of CUBE) {
			const ramp = actionRamp({ primaryColor: '#1c6b80', actionColor, inkColor: INK });
			if (!ramp) continue;
			accepted++;

			for (const [mode, r] of [
				['light', ramp.light],
				['dark', ramp.dark]
			] as const) {
				for (const [what, bg] of [
					['action', r.action],
					['hover', r.actionHover]
				] as const) {
					const ratio = contrastRatio(bg, r.actionInk);
					if (ratio < 4.5) failures.push(`${actionColor} ${mode} ${what}: ${ratio.toFixed(2)}:1`);
				}
			}
		}

		expect(failures).toEqual([]);
		// A sweep that accepted nothing would pass vacuously.
		expect(accepted).toBeGreaterThan(300);
	});
});

describe('themeIssues', () => {
	it('reports a dark surface, a weak ink and an unusable action colour', () => {
		expect(themeIssues(parseBranding({ surfaceColor: '#333333' }))).toContainEqual({
			field: 'surfaceColor',
			reason: 'surface-too-dark'
		});
		expect(themeIssues(parseBranding({ inkColor: '#999999' }))).toContainEqual({
			field: 'inkColor',
			reason: 'ink-contrast'
		});
		expect(
			themeIssues(parseBranding({ actionColor: '#808080', inkColor: '#707070' }))
		).toContainEqual({ field: 'actionColor', reason: 'action-contrast' });
		expect(themeIssues(parseBranding({}))).toEqual([]);
	});
});
