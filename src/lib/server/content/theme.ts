import { coversRegular } from '#lib/font-faces.ts';
import { contrastRatio, MIN_SURFACE_LUMINANCE, WCAG_AA_TEXT } from '#lib/contrast.ts';
import {
	accentRamp,
	DARK_ACCENT_MAX_LUMINANCE,
	DARK_ACCENT_MIN_LUMINANCE,
	fontFaceUrl,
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

export function fontFaceCss(faces: Branding['fontFaces']): string {
	// Without the body face the others would style headings only, so none are declared.
	if (!faces.some(coversRegular)) return '';

	let css = '';
	// Only numbers, literals and a hex digest: nothing an operator typed may reach this text.
	for (const face of faces) {
		const format = FORMAT_HINT[face.contentType];
		const { min, max } = face.weight;
		css +=
			`\n@font-face {\n` +
			`\tfont-family: 'Operator';\n` +
			`\tfont-weight: ${min === max ? min : `${min} ${max}`};\n` +
			`\tfont-style: ${face.style === 'italic' ? 'italic' : 'normal'};\n` +
			`\tfont-display: swap;\n` +
			`\tsrc: url(${fontFaceUrl(face)})` +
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
		(branding.fontFaces.some(coversRegular)
			? `\t--ui-font-portal: 'Operator', ${PRODUCT_FONT_STACK};\n`
			: '') +
		`}\n` +
		fontFaceCss(branding.fontFaces)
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

/** An SVG is stored as it came: only the stored-bytes CSP's sandbox keeps its scripts inert. */
export function sniffLogoType(
	bytes: Uint8Array
): 'image/png' | 'image/webp' | 'image/svg+xml' | null {
	const at = (offset: number, signature: number[]) =>
		bytes.length >= offset + signature.length &&
		signature.every((byte, index) => bytes[offset + index] === byte);

	if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
	if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';

	const head = new TextDecoder('utf-8', { fatal: false })
		.decode(bytes.subarray(0, 4096))
		.replace(/^\ufeff/, '');
	return startsAsSvg(head) ? 'image/svg+xml' : null;
}

const SKIPPED = [
	['<!--', '-->'],
	['<?', '?>']
] as const;

/** Not one pattern: a repeated group around a comment backtracks exponentially. */
function startsAsSvg(head: string): boolean {
	let rest = head.trimStart();
	for (;;) {
		const skipped = SKIPPED.find(([open]) => rest.startsWith(open));
		if (skipped) {
			const [open, close] = skipped;
			const end = rest.indexOf(close, open.length);
			if (end === -1) return false;
			rest = rest.slice(end + close.length).trimStart();
			continue;
		}
		if (!/^<!DOCTYPE\s/i.test(rest)) return /^<svg[\s>]/i.test(rest);
		const after = afterDoctype(rest);
		if (after === null) return false;
		rest = after.trimStart();
	}
}

/**
 * Of an internal subset, only what Illustrator writes is let through: entities that are plain text.
 * One could otherwise read another file, hold markup, or expand without end.
 */
function afterDoctype(text: string): string | null {
	const opening = /^<!DOCTYPE[^>[]*([>[])/i.exec(text);
	if (!opening) return null;
	let rest = text.slice(opening[0].length);
	if (opening[1] === '>') return rest;
	for (;;) {
		const item = /^\s*(?:<!--[^]*?-->|<!ENTITY\s+[\w:.-]+\s+(?:"[^"<&%]*"|'[^'<&%]*')\s*>)/.exec(
			rest
		);
		if (!item) break;
		rest = rest.slice(item[0].length);
	}
	const closing = /^\s*\]\s*>/.exec(rest);
	return closing && rest.slice(closing[0].length);
}
