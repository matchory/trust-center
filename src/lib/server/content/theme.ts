import { contrastRatio, WCAG_AA_TEXT } from '$lib/contrast';
import {
	accentRamp,
	DARK_ACCENT_MAX_LUMINANCE,
	DARK_ACCENT_MIN_LUMINANCE,
	luminance,
	parseHex,
	toHex,
	withLuminance,
	type Branding
} from './branding';

/* The action colour is the background of the one main button per screen
 * (spec 2026-12-02-portal-design-and-theme §4.3). Unlike the accent it is never
 * a link colour, so it is not darkened to a luminance ceiling: an operator's
 * bright orange stays orange and the ink is chosen to suit it instead. */

export interface ActionRamp {
	action: string;
	actionHover: string;
	actionInk: string;
}

const WHITE = '#ffffff';
const DARK_ACTION_INK = '#0e1116';

/** Spec §4.3: the surface the light theme paints panels and the footer on. */
const MIN_SURFACE_LUMINANCE = 0.85;
const MIN_INK_CONTRAST = 7;

/** Candidate hovers in order of preference; the first that keeps the ink legible wins. */
function lightHoverCandidates(action: string): string[] {
	const rgb = parseHex(action);
	const lum = luminance(rgb);
	const darker = toHex(withLuminance(rgb, lum >= 0.045 ? lum * 0.68 : lum + 0.03));
	// Darkening lowers contrast under dark ink, so lightening is the way out.
	const lighter = toHex(withLuminance(rgb, Math.min(0.95, lum + 0.11)));
	return [darker, lighter];
}

function lightRamp(action: string, inkColor: string): ActionRamp | null {
	// Whichever of ink and white reads better; white wins ties, as the accent's does.
	const inks = [inkColor, WHITE].sort(
		(a, b) => contrastRatio(action, b) - contrastRatio(action, a)
	);

	for (const actionInk of inks) {
		if (contrastRatio(action, actionInk) < WCAG_AA_TEXT) continue;
		// The hover is re-checked against the chosen ink: a hover that drops below
		// 4.5:1 is a button whose label becomes unreadable on pointer-over.
		const actionHover = lightHoverCandidates(action).find(
			(hover) => hover !== action && contrastRatio(hover, actionInk) >= WCAG_AA_TEXT
		);
		if (actionHover) return { action, actionHover, actionInk };
	}

	return null;
}

function darkRamp(source: string): ActionRamp {
	const rgb = parseHex(source);
	const action = withLuminance(
		rgb,
		Math.min(Math.max(luminance(rgb), DARK_ACCENT_MIN_LUMINANCE), DARK_ACCENT_MAX_LUMINANCE)
	);
	return {
		action: toHex(action),
		actionHover: toHex(withLuminance(action, luminance(action) + 0.11)),
		actionInk: DARK_ACTION_INK
	};
}

/**
 * Null when no ink reaches 4.5:1 on the colour, which the settings screen
 * turns into a refusal. With no `actionColor` the button follows the accent.
 */
export function actionRamp(
	branding: Pick<Branding, 'primaryColor' | 'actionColor' | 'inkColor'>
): { light: ActionRamp; dark: ActionRamp } | null {
	const lightSource = branding.actionColor ?? accentRamp(branding.primaryColor).light.accent;
	const light = lightRamp(lightSource.toLowerCase(), branding.inkColor.toLowerCase());
	if (!light) return null;

	return { light, dark: darkRamp(branding.actionColor ?? branding.primaryColor) };
}

export type ThemeIssue = {
	field: 'actionColor' | 'surfaceColor' | 'inkColor';
	reason: 'action-contrast' | 'surface-too-dark' | 'ink-contrast';
};

/**
 * Not called from `parseBranding`: a value saved before these rules existed
 * must keep parsing and rendering, so the settings screen reports instead.
 */
export function themeIssues(branding: Branding): ThemeIssue[] {
	const issues: ThemeIssue[] = [];

	if (luminance(parseHex(branding.surfaceColor)) < MIN_SURFACE_LUMINANCE) {
		issues.push({ field: 'surfaceColor', reason: 'surface-too-dark' });
	}
	if (
		contrastRatio(branding.inkColor, branding.surfaceColor) < MIN_INK_CONTRAST ||
		contrastRatio(branding.inkColor, WHITE) < MIN_INK_CONTRAST
	) {
		issues.push({ field: 'inkColor', reason: 'ink-contrast' });
	}
	if (actionRamp(branding) === null) {
		issues.push({ field: 'actionColor', reason: 'action-contrast' });
	}

	return issues;
}
