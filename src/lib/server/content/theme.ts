import { FONT_WEIGHTS } from '#lib/content-types.ts';
import { contrastRatio, WCAG_AA_TEXT } from '#lib/contrast.ts';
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

// Not darkened like the accent: it is only ever a background, and its ink is chosen to suit it.
export interface ActionRamp {
	action: string;
	actionHover: string;
	actionInk: string;
}

const WHITE = '#ffffff';
const PRODUCT_FONT_STACK =
	"'Atkinson Hyperlegible Next Variable', ui-sans-serif, system-ui, sans-serif";
const DARK_ACTION_INK = '#0e1116';

const MIN_SURFACE_LUMINANCE = 0.85;
const MIN_INK_CONTRAST = 7;

function lightHoverCandidates(action: string): string[] {
	const rgb = parseHex(action);
	const lum = luminance(rgb);
	const darker = toHex(withLuminance(rgb, lum >= 0.045 ? lum * 0.68 : lum + 0.03));
	const lighter = toHex(withLuminance(rgb, Math.min(0.95, lum + 0.11)));
	return [darker, lighter];
}

function lightRamp(action: string, inkColor: string): ActionRamp | null {
	const inks = [inkColor, WHITE].sort(
		(a, b) => contrastRatio(action, b) - contrastRatio(action, a)
	);

	for (const actionInk of inks) {
		if (contrastRatio(action, actionInk) < WCAG_AA_TEXT) continue;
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

/** Not called from `parseBranding`: a value saved before these rules must still parse. */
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

const FORMAT_HINT: Record<string, string> = {
	'font/woff2': 'woff2',
	'font/woff': 'woff',
	'font/ttf': 'truetype',
	'font/otf': 'opentype'
};

export function fontFaceCss(fonts: Branding['fonts']): string {
	if (!fonts['400']) return '';

	let css = '';

	// The fixed list, not the stored keys: the weight goes into the CSS unescaped.
	for (const weight of FONT_WEIGHTS) {
		const file = fonts[weight];
		if (!file) continue;
		const format = FORMAT_HINT[file.contentType];
		css +=
			`\n@font-face {\n` +
			`\tfont-family: 'Operator';\n` +
			`\tfont-weight: ${weight};\n` +
			`\tfont-style: normal;\n` +
			`\tfont-display: swap;\n` +
			`\tsrc: url(/api/branding/font/${weight}?v=${file.sha256.slice(0, 12)})` +
			(format ? ` format('${format}');\n` : `;\n`) +
			`}\n`;
	}

	return css;
}

/**
 * `:root:root` because SvelteKit links this file before `app.css`, which would win a tie.
 * The ramp and not `--ui-accent`, which `app.css` re-aliases in dark mode.
 * Surface and ink stay light-only: a palette chosen for a light page is unreadable in the dark.
 */
export function brandingCss(branding: Branding): string {
	const ramp = accentRamp(branding.primaryColor);
	// Null for a colour saved before validation existed: `app.css`'s defaults then apply.
	const action = actionRamp(branding);

	return (
		`:root {\n` +
		`\t--tc-primary: ${branding.primaryColor};\n` +
		`\t--tc-surface: ${branding.surfaceColor};\n` +
		`\t--tc-ink: ${branding.inkColor};\n` +
		`}\n\n` +
		`:root:root {\n` +
		`\t--ui-light-canvas: var(--tc-surface);\n` +
		`\t--ui-light-ink: var(--tc-ink);\n\n` +
		`\t--ui-light-accent: ${ramp.light.accent};\n` +
		`\t--ui-light-accent-hover: ${ramp.light.accentHover};\n` +
		`\t--ui-light-accent-ink: ${ramp.light.accentInk};\n` +
		`\t--ui-light-accent-surface: ${ramp.light.accentSurface};\n\n` +
		`\t--ui-dark-accent: ${ramp.dark.accent};\n` +
		`\t--ui-dark-accent-hover: ${ramp.dark.accentHover};\n` +
		`\t--ui-dark-accent-ink: ${ramp.dark.accentInk};\n` +
		`\t--ui-dark-accent-surface: ${ramp.dark.accentSurface};\n` +
		(action
			? `\n\t--ui-light-action: ${action.light.action};\n` +
				`\t--ui-light-action-hover: ${action.light.actionHover};\n` +
				`\t--ui-light-action-ink: ${action.light.actionInk};\n\n` +
				`\t--ui-dark-action: ${action.dark.action};\n` +
				`\t--ui-dark-action-hover: ${action.dark.actionHover};\n` +
				`\t--ui-dark-action-ink: ${action.dark.actionInk};\n`
			: '') +
		`\n\t--ui-radius: ${branding.cornerStyle === 'crisp' ? '4px' : '8px'};\n` +
		`\t--ui-body-weight: ${branding.bodyWeight === 'light' ? 300 : 400};\n` +
		(branding.fonts['400'] ? `\t--ui-font-portal: 'Operator', ${PRODUCT_FONT_STACK};\n` : '') +
		`}\n` +
		fontFaceCss(branding.fonts)
	);
}

const FONT_SIGNATURES: [string, number[]][] = [
	['font/woff2', [0x77, 0x4f, 0x46, 0x32]],
	['font/woff', [0x77, 0x4f, 0x46, 0x46]],
	['font/ttf', [0x00, 0x01, 0x00, 0x00]],
	['font/otf', [0x4f, 0x54, 0x54, 0x4f]]
];

/** From the bytes, never the file name or declared type: it is served verbatim under `nosniff`. */
export function sniffFontType(
	bytes: Uint8Array
): 'font/woff2' | 'font/woff' | 'font/ttf' | 'font/otf' | null {
	for (const [type, signature] of FONT_SIGNATURES) {
		if (bytes.length >= 4 && signature.every((byte, index) => bytes[index] === byte)) {
			return type as 'font/woff2' | 'font/woff' | 'font/ttf' | 'font/otf';
		}
	}
	return null;
}
