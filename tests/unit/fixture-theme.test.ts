import { describe, expect, it } from 'vitest';
import { parseBranding } from '../../src/lib/server/content/branding';
import { actionRamp, themeIssues } from '../../src/lib/server/content/theme';
import { FIXTURE_THEME } from '../helpers/theme';

describe('the fixture theme', () => {
	const branding = parseBranding(FIXTURE_THEME);

	it('passes every theme rule', () => {
		expect(themeIssues(branding)).toEqual([]);
	});

	it('derives an action ramp', () => {
		expect(actionRamp(branding)).not.toBeNull();
	});
});
